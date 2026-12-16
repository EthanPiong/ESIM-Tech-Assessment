import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { BackgroundTasks } from '../../common/background/background-tasks.js';
import { AppLogger } from '../../common/logger/app-logger.service.js';
import { isKnownCurrency } from '../../common/money/currency.js';
import { toDecimal } from '../../common/money/money.js';
import type { Channel } from '../../generated/prisma/client.js';
import { CHANNEL_LISTING_RULES } from '../channels/constants/channel-rules.js';
import { ExchangeRateService } from '../pricing/exchange-rate.service.js';
import { PriceSyncService } from '../pricing/price-sync.service.js';
import { PricingService } from '../pricing/pricing.service.js';
import { findListingViolations } from './grouping/listing-checker.js';
import {
  findPriceWarnings,
  type PriceWarningCode,
} from './grouping/price-warnings.js';
import { ListingRepository } from './listing.repository.js';
import {
  CHANNELS,
  ListingService,
  toPricedOptions,
} from './listing.service.js';

/**
 * Admin price and rate changes. A change is checked against the
 * channel rules before it is saved, then pushed to the channel in the
 * background; the price sync job retries whatever that push misses.
 *
 * Two kinds of check on a price:
 * - a channel rule (e.g. Shopee 7x) or a price of 0 is refused, always;
 * - a price that is allowed but looks wrong (below cost, a smaller option
 *   costing more) is saved only when the admin names each warning in
 *   confirmWarnings; otherwise 409 lists them.
 */
/** Warnings spelled out in a 409 message; the answer lists them all */
const SHOWN_WARNINGS = 3;

@Injectable()
export class PriceAdminService {
  constructor(
    private readonly listings: ListingRepository,
    private readonly listingService: ListingService,
    private readonly pricing: PricingService,
    private readonly exchangeRates: ExchangeRateService,
    private readonly priceSync: PriceSyncService,
    private readonly background: BackgroundTasks,
    private readonly logger: AppLogger,
  ) {}

  /** Refused (422, price unchanged) when the listing would break its channel rules, e.g. Shopee 7x (L6) */
  async setManualPrice(
    variationId: string,
    manualBuyerPrice: string | null,
    confirmWarnings: PriceWarningCode[] = [],
  ) {
    const listing = await this.listings.findListingOfVariation(variationId);
    if (!listing)
      throw new NotFoundException(`Variation ${variationId} not found`);
    if (manualBuyerPrice !== null && toDecimal(manualBuyerPrice).isZero()) {
      throw new BadRequestException('A price must be above 0');
    }
    const pricing = await this.pricing.loadChannelPricing(
      listing.channel,
      listing.variations.map((variation) => variation.product.providerCurrency),
    );
    const violations = findListingViolations(
      {
        name: listing.name,
        variations: listing.variations.map((variation) => ({
          productId: variation.productId,
          productCode: variation.product.code,
          destination: variation.product.destination,
          type: variation.product.type,
          dataGb: variation.product.dataGb,
          days: variation.product.days,
          buyerPrice: pricing.buyerPrice(
            variation.product,
            variation.id === variationId
              ? manualBuyerPrice
              : variation.manualBuyerPrice,
          ),
        })),
      },
      CHANNEL_LISTING_RULES[listing.channel],
    );
    if (violations.length > 0) {
      throw new UnprocessableEntityException({
        message: `"${listing.name}" ${violations.join('; ')}`,
        violations,
      });
    }
    const variation = listing.variations.find(
      (candidate) => candidate.id === variationId,
    )!;
    // Only warnings about this variation: an old one elsewhere in the
    // listing must not block an unrelated change
    const warnings = findPriceWarnings(
      toPricedOptions(listing, pricing, { variationId, manualBuyerPrice }),
    ).filter((warning) =>
      warning.productCodes.includes(variation.product.code),
    );
    const unconfirmed = warnings.filter(
      (warning) => !confirmWarnings.includes(warning.code),
    );
    if (unconfirmed.length > 0) {
      const codes = [...new Set(unconfirmed.map((warning) => warning.code))];
      const shown = unconfirmed
        .slice(0, SHOWN_WARNINGS)
        .map((warning) => warning.message);
      const more = unconfirmed.length - shown.length;
      throw new ConflictException({
        message:
          `Not saved: ${shown.join('; ')}${more > 0 ? ` (and ${more} more)` : ''}. ` +
          `To keep this price, send it again with confirmWarnings: ${JSON.stringify(codes)}`,
        warnings: unconfirmed,
      });
    }
    if (warnings.length > 0) {
      this.logger.pino.warn(
        {
          stage: 'PRICE_CONFIRM',
          variationId,
          manualBuyerPrice,
          confirmed: warnings.map((warning) => warning.code),
        },
        'admin kept a price despite warnings',
      );
    }
    await this.listings.setManualPrice(variationId, manualBuyerPrice);
    this.background.run('PRICE_PUSH', () =>
      this.priceSync.syncListing(listing.id),
    );
    return {
      variationId,
      listing: listing.name,
      channel: listing.channel,
      buyerPrice: pricing
        .buyerPrice(variation.product, manualBuyerPrice)
        .toFixed(),
      confirmedWarnings: warnings,
    };
  }

  listRates() {
    return this.exchangeRates.list();
  }

  /**
   * Saves the rate, then re-checks every channel: a new rate can push a
   * Shopee listing over 7x, or a manual price below cost. The rate is saved
   * either way (it is a fact); the listings that now break a rule, and those
   * with price warnings, are returned for the admin to fix.
   */
  async setRate(fromCurrency: string, toCurrency: string, rate: string) {
    for (const code of [fromCurrency, toCurrency]) {
      if (!isKnownCurrency(code))
        throw new BadRequestException(
          `${code} is not an ISO 4217 currency we know`,
        );
    }
    const saved = await this.exchangeRates.set(fromCurrency, toCurrency, rate);
    const brokenListings: {
      channel: Channel;
      listing: string;
      violations: string[];
    }[] = [];
    const listingsWithWarnings: {
      channel: Channel;
      listing: string;
      warnings: string[];
    }[] = [];
    for (const channel of CHANNELS) {
      try {
        const report = await this.listingService.report(channel);
        for (const listing of report.listings) {
          if (listing.violations.length > 0)
            brokenListings.push({
              channel,
              listing: listing.name,
              violations: listing.violations,
            });
          if (listing.warnings.length > 0)
            listingsWithWarnings.push({
              channel,
              listing: listing.name,
              warnings: listing.warnings.map((warning) => warning.message),
            });
        }
      } catch {
        // A channel priced in another currency without a rate yet: nothing to check
      }
    }
    this.background.run('PRICE_PUSH', () => this.priceSync.syncRound());
    return { rate: saved, brokenListings, listingsWithWarnings };
  }
}
