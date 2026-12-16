import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { backoffDelay, sleep } from '../../common/async/backoff.js';
import { runWithContext } from '../../common/context/request-context.js';
import { isTemporaryHttpFailure } from '../../common/http/json-http.client.js';
import { JobLockRepository } from '../../common/locks/job-lock.repository.js';
import { AppLogger } from '../../common/logger/app-logger.service.js';
import type { Decimal } from '../../common/money/money.js';
import type { Env } from '../../config/env.schema.js';
import type { Channel } from '../../generated/prisma/client.js';
import {
  CHANNEL_REGISTRY,
  type ChannelAdapter,
  type ChannelRegistry,
} from '../channels/interfaces/channel-adapter.interface.js';
import {
  PriceSyncRepository,
  type ListingForSync,
} from './price-sync.repository.js';
import { PricingService } from './pricing.service.js';
import { type PriceSyncReport } from './interfaces/price-sync-report.interface.js';

/**
 * Keeps channel prices equal to our current prices. The
 * to-do list is the database itself: a variation whose channelBuyerPrice is
 * not its current price. One request per listing, then read back; only what
 * the channel really shows is stored. When the channel shows another price
 * or the call fails for now (no answer, 5xx, 429), the listing is pushed again
 * at once with exponential backoff; a refused push (e.g. during a promotion)
 * waits for the next round, since pushing it again straight away would be
 * refused too.
 */
/** One push and up to two retries, after PRICE_PUSH_RETRY_BASE_MS and twice that */
const PUSH_ATTEMPTS = 3;

@Injectable()
export class PriceSyncService {
  constructor(
    private readonly listings: PriceSyncRepository,
    private readonly pricing: PricingService,
    @Inject(CHANNEL_REGISTRY) private readonly channels: ChannelRegistry,
    private readonly locks: JobLockRepository,
    private readonly config: ConfigService<Env, true>,
    private readonly logger: AppLogger,
  ) {}

  private get retryBaseMs(): number {
    return this.config.get('PRICE_PUSH_RETRY_BASE_MS', { infer: true });
  }

  /** One round of the price sync job, also `npm run push-prices` */
  async syncRound(): Promise<PriceSyncReport> {
    const report: PriceSyncReport = { listings: 0, pushed: 0, failed: 0 };
    let budget = this.config.get('PRICE_SYNC_BATCH', { infer: true });
    for (const adapter of this.pushingAdapters()) {
      const outdated = await this.outdatedListings(adapter.channel);
      for (const { listing, prices } of outdated.slice(
        0,
        Math.max(budget, 0),
      )) {
        budget--;
        report.listings++;
        if (await this.push(adapter, listing, prices)) report.pushed++;
        else report.failed++;
      }
    }
    return report;
  }

  /** After an admin change: push this listing now instead of waiting for the round */
  async syncListing(listingId: string): Promise<boolean> {
    const listing = await this.listings.findListing(listingId);
    const adapter = listing ? this.channels.get(listing.channel) : undefined;
    if (!listing || !adapter?.pushPrices) return false;
    const prices = await this.currentPrices(listing.channel, [listing]);
    return this.push(adapter, listing, prices[0]);
  }

  private pushingAdapters(): ChannelAdapter[] {
    return [...this.channels.values()].filter(
      (adapter) => 'pushPrices' in adapter && 'readPrices' in adapter,
    );
  }

  private async outdatedListings(channel: Channel) {
    const listings = await this.listings.findListings(channel);
    const prices = await this.currentPrices(channel, listings);
    return listings
      .map((listing, index) => ({ listing, prices: prices[index] }))
      .filter(({ listing, prices: current }) =>
        listing.variations.some((variation) => {
          const price = current.get(variation.id)!;
          return (
            variation.channelBuyerPrice === null ||
            !variation.channelBuyerPrice.equals(price)
          );
        }),
      );
  }

  /** Current price of every variation, keyed by variation id, per listing */
  private async currentPrices(
    channel: Channel,
    listings: ListingForSync[],
  ): Promise<Map<string, Decimal>[]> {
    const pricing = await this.pricing.loadChannelPricing(
      channel,
      listings.flatMap((listing) =>
        listing.variations.map(
          (variation) => variation.product.providerCurrency,
        ),
      ),
    );
    return listings.map(
      (listing) =>
        new Map(
          listing.variations.map((variation) => [
            variation.id,
            pricing.buyerPrice(variation.product, variation.manualBuyerPrice),
          ]),
        ),
    );
  }

  /**
   * Pushes all variations of one listing in one request, under a per-listing
   * lock (a PostgreSQL advisory lock, so it holds across instances): an
   * admin-triggered push, the job and the retries never push the same
   * listing at once. Returns true when the read-back prices match.
   */
  private async push(
    adapter: ChannelAdapter,
    listing: ListingForSync,
    prices: Map<string, Decimal>,
  ): Promise<boolean> {
    return runWithContext({ channel: adapter.channel }, async () => {
      let matched = false;
      const ran = await this.locks.runExclusive(
        `price-listing:${listing.id}`,
        async () => {
          const lines = listing.variations.map((variation) => ({
            variationRef: variation.channelRef!,
            price: prices.get(variation.id)!.toFixed(),
          }));
          const log = { stage: 'PRICE_PUSH', listingId: listing.id };
          for (let attempt = 1; ; attempt++) {
            try {
              await adapter.pushPrices!(listing.channelRef!, lines);
              const shown = await adapter.readPrices!(listing.channelRef!);
              await this.listings.saveChannelPrices(listing.id, shown);
              matched = this.showsPrices(listing, prices, lines, shown);
              if (matched) return;
              this.logger.pino.warn(
                { ...log, attempt },
                'channel shows other prices',
              );
            } catch (error) {
              if (!isTemporaryHttpFailure(error)) {
                // A refusal (e.g. during a promotion) would be refused again now
                this.logger.pino.error(
                  { ...log, err: error, listing: listing.name },
                  'price push refused; will push again next round',
                );
                return;
              }
              this.logger.pino.warn(
                { ...log, err: error, attempt },
                'price push failed for now',
              );
            }
            if (attempt === PUSH_ATTEMPTS) {
              this.logger.pino.error(
                { ...log, listing: listing.name },
                'prices still not right; will push again next round',
              );
              return;
            }
            // Still holding the listing lock: nothing else pushes it meanwhile
            await sleep(backoffDelay(attempt, this.retryBaseMs));
          }
        },
      );
      return ran && matched;
    });
  }

  /** Whether the channel now shows every price we pushed */
  private showsPrices(
    listing: ListingForSync,
    prices: Map<string, Decimal>,
    pushed: { variationRef: string }[],
    shown: { variationRef: string; price: string }[],
  ): boolean {
    const shownByRef = new Map(
      shown.map((line) => [line.variationRef, line.price]),
    );
    return pushed.every((line) => {
      const price = shownByRef.get(line.variationRef);
      return (
        price !== undefined &&
        prices.get(this.variationId(listing, line.variationRef))!.equals(price)
      );
    });
  }

  private variationId(listing: ListingForSync, variationRef: string): string {
    return listing.variations.find(
      (variation) => variation.channelRef === variationRef,
    )!.id;
  }
}
