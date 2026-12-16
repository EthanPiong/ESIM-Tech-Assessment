import { Injectable } from '@nestjs/common';
import { AppLogger } from '../../common/logger/app-logger.service.js';
import { formatAmount } from '../../common/money/money.js';
import type { Channel, Product } from '../../generated/prisma/client.js';
import { TransactionRunner } from '../../prisma/transaction-runner.js';
import { CHANNEL_LISTING_RULES } from '../channels/constants/channel-rules.js';
import { PricingService } from '../pricing/pricing.service.js';
import {
  findListingViolations,
  findRepeatedProducts,
  priceRange,
  type CheckedListing,
} from './grouping/listing-checker.js';
import {
  dataOptionLabel,
  dataSortKey,
  dayOptionLabel,
  tierNames,
} from './grouping/listing-options.js';
import { planListings, type ListingPlan } from './grouping/listing-planner.js';
import {
  findPriceWarnings,
  type PricedOption,
} from './grouping/price-warnings.js';
import type {
  ChannelListingReport,
  ListingLine,
} from './interfaces/listing-report.interface.js';
import { ListingRepository, type StoredListing } from './listing.repository.js';
import { ProductRepository } from './product.repository.js';

import { CHANNELS } from '../channels/constants/channel-settings.js';
import { type GenerateResult } from './interfaces/generate-result.interface.js';
import { type ChannelPricing } from '../pricing/interfaces/channel-pricing.interface.js';

export { CHANNELS };

@Injectable()
export class ListingService {
  constructor(
    private readonly products: ProductRepository,
    private readonly listings: ListingRepository,
    private readonly pricing: PricingService,
    private readonly transactions: TransactionRunner,
    private readonly logger: AppLogger,
  ) {}

  /** Plans and stores the listings of one channel. */
  async generate(channel: Channel): Promise<GenerateResult> {
    const { plan, manualPrices } = await this.plan(channel);
    const channelCurrency = this.pricing.channelCurrency(channel);
    const failed: string[] = [];

    // One transaction per listing: one failing listing does not undo the others
    for (const listing of plan.listings) {
      try {
        await this.transactions.run((transaction) =>
          this.listings.saveListing(
            transaction,
            { channel, name: listing.name, channelCurrency },
            listing.products.map((product) => ({
              productId: product.id,
              manualBuyerPrice: manualPrices.get(product.id) ?? null,
            })),
          ),
        );
      } catch (error) {
        failed.push(listing.name);
        this.logger.pino.error(
          { err: error, stage: 'SAVE_LISTING', channel, listing: listing.name },
          'listing could not be saved',
        );
      }
    }
    if (failed.length === 0) {
      await this.listings.removeListingsExcept(
        channel,
        plan.listings.map((listing) => listing.name),
      );
    }
    return {
      channel,
      listings: plan.listings.length,
      discarded: plan.discarded.length,
      failed,
    };
  }

  async generateAll(): Promise<GenerateResult[]> {
    const results: GenerateResult[] = [];
    for (const channel of CHANNELS) results.push(await this.generate(channel));
    return results;
  }

  /**
   * Reads the stored listings and prices back and checks them.
   * Discard reasons come from planning again in memory; they are not stored.
   */
  async report(channel: Channel): Promise<ChannelListingReport> {
    const rules = CHANNEL_LISTING_RULES[channel];
    const [stored, allProducts] = await Promise.all([
      this.listings.findChannelListings(channel),
      this.products.findAll(),
    ]);
    const pricing = await this.loadPricing(channel, allProducts);
    const checked = stored.map((listing) => toCheckedListing(listing, pricing));
    const { plan } = await this.plan(channel, allProducts, pricing);

    const listedIds = new Set(
      checked.flatMap((listing) =>
        listing.variations.map((variation) => variation.productId),
      ),
    );
    const discarded = plan.discarded.filter(
      ({ product }) => !listedIds.has(product.id),
    );
    const violations = findRepeatedProducts(checked);
    const unexplained = allProducts.filter(
      (product) =>
        !listedIds.has(product.id) &&
        !discarded.some((item) => item.product.id === product.id),
    );
    for (const product of unexplained) {
      violations.push(
        `${product.code} is neither listed nor discarded; run seed to regroup`,
      );
    }

    return {
      channel,
      channelCurrency: pricing.channelCurrency,
      listings: stored.map((listing, index) =>
        toListingLine(
          listing,
          checked[index],
          rules,
          pricing.channelCurrency,
          findPriceWarnings(toPricedOptions(listing, pricing)),
        ),
      ),
      discarded: discarded.map(({ product, reason }) => ({
        productCode: product.code,
        reason,
      })),
      violations,
      productCount: allProducts.length,
    };
  }

  private async plan(
    channel: Channel,
    knownProducts?: Product[],
    knownPricing?: ChannelPricing,
  ): Promise<{
    plan: ListingPlan;
    manualPrices: Map<string, Product['providerCost']>;
  }> {
    const allProducts = knownProducts ?? (await this.products.findAll());
    const pricing =
      knownPricing ?? (await this.loadPricing(channel, allProducts));
    const manualPrices = new Map<string, Product['providerCost']>();
    for (const listing of await this.listings.findChannelListings(channel)) {
      for (const variation of listing.variations) {
        if (variation.manualBuyerPrice !== null) {
          manualPrices.set(variation.productId, variation.manualBuyerPrice);
        }
      }
    }
    const plan = planListings(
      allProducts.map((product) => ({
        ...product,
        buyerPrice: pricing.buyerPrice(product, manualPrices.get(product.id)),
      })),
      CHANNEL_LISTING_RULES[channel],
    );
    return { plan, manualPrices };
  }

  private loadPricing(
    channel: Channel,
    products: Product[],
  ): Promise<ChannelPricing> {
    return this.pricing.loadChannelPricing(
      channel,
      products.map((product) => product.providerCurrency),
    );
  }
}

function toCheckedListing(
  listing: StoredListing,
  pricing: ChannelPricing,
): CheckedListing {
  return {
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
        variation.manualBuyerPrice,
      ),
    })),
  };
}

function toListingLine(
  stored: StoredListing,
  checked: CheckedListing,
  rules: (typeof CHANNEL_LISTING_RULES)[Channel],
  channelCurrency: string,
  warnings: ListingLine['warnings'],
): ListingLine {
  const order = [...checked.variations].sort(
    (left, right) =>
      dataSortKey(left) - dataSortKey(right) || left.days - right.days,
  );
  const dataOptions = [
    ...new Map(
      order.map((item) => [dataSortKey(item), dataOptionLabel(item)]),
    ).values(),
  ];
  const dayOptions = [
    ...new Set(
      [...order]
        .sort((left, right) => left.days - right.days)
        .map((item) => item.days),
    ),
  ].map(dayOptionLabel);
  const [firstTier, secondTier] = tierNames(order[0]?.type ?? 'DAILY_PACK');
  const tiers =
    firstTier === 'Data'
      ? [
          { name: firstTier, options: dataOptions },
          { name: secondTier, options: dayOptions },
        ]
      : [
          { name: firstTier, options: dayOptions },
          { name: secondTier, options: dataOptions },
        ];
  const storedByProduct = new Map(
    stored.variations.map((variation) => [variation.productId, variation]),
  );
  const range = order.length > 0 ? priceRange(order) : null;
  return {
    name: stored.name,
    tiers,
    variations: order.map((item) => ({
      dataOption: dataOptionLabel(item),
      dayOption: dayOptionLabel(item.days),
      productCode: item.productCode,
      buyerPrice: formatAmount(item.buyerPrice, channelCurrency),
      manual: storedByProduct.get(item.productId)?.manualBuyerPrice != null,
      variationId: storedByProduct.get(item.productId)?.id ?? '',
      variationRef: storedByProduct.get(item.productId)?.channelRef ?? null,
    })),
    lowestPrice: range ? formatAmount(range.lowest, channelCurrency) : '-',
    highestPrice: range ? formatAmount(range.highest, channelCurrency) : '-',
    priceRatio: range ? range.highest.div(range.lowest).toFixed(2) : '-',
    violations: findListingViolations(checked, rules),
    warnings,
  };
}

/**
 * The listing's options with their price and cost, for findPriceWarnings.
 * `change` tries one variation at another manual price before it is saved.
 */
export function toPricedOptions(
  listing: StoredListing,
  pricing: ChannelPricing,
  change?: { variationId: string; manualBuyerPrice: string | null },
): PricedOption[] {
  return listing.variations.map((variation) => ({
    productCode: variation.product.code,
    type: variation.product.type,
    dataGb: variation.product.dataGb,
    days: variation.product.days,
    buyerPrice: pricing.buyerPrice(
      variation.product,
      variation.id === change?.variationId
        ? change.manualBuyerPrice
        : variation.manualBuyerPrice,
    ),
    cost: pricing.costInChannelCurrency(variation.product),
  }));
}
