import type { Decimal } from '../../../common/money/money.js';
import type { ProductType } from '../../../generated/prisma/client.js';
import type { ListingRules } from '../../channels/constants/channel-rules.js';
import { dataSortKey, MIN_DAY_OPTIONS } from './listing-options.js';

export interface CheckedVariation {
  productId: string;
  productCode: string;
  destination: string;
  type: ProductType;
  dataGb: number | null;
  days: number;
  buyerPrice: Decimal;
}

export interface CheckedListing {
  name: string;
  variations: CheckedVariation[];
}

/** Tiers every listing uses: data and days (README example) */
const LISTING_TIERS = 2;

/**
 * Checks one stored listing against the channel rules. Written apart
 * from the planner on purpose: it re-derives everything from the stored
 * variations and prices, so a planner bug or a manual price cannot slip past.
 * Also used before an admin price change is saved.
 */
export function findListingViolations(
  listing: CheckedListing,
  rules: ListingRules,
): string[] {
  const { variations } = listing;
  if (variations.length === 0) return ['has no variations'];
  const violations: string[] = [];

  const units = new Set(
    variations.map((variation) => `${variation.destination} ${variation.type}`),
  );
  if (units.size > 1)
    violations.push(`mixes destinations or types: ${[...units].join(', ')}`);

  if (LISTING_TIERS > rules.maxTiers) {
    violations.push(`uses ${LISTING_TIERS} tiers, limit ${rules.maxTiers}`);
  }
  if (rules.maxVariations !== null && variations.length > rules.maxVariations) {
    violations.push(
      `has ${variations.length} variations, limit ${rules.maxVariations}`,
    );
  }

  const combinations = new Set<string>();
  for (const variation of variations) {
    const combination = `${dataSortKey(variation)}|${variation.days}`;
    if (combinations.has(combination)) {
      violations.push(
        `repeats data ${variation.dataGb ?? 'unlimited'} x ${variation.days} days`,
      );
    }
    combinations.add(combination);
  }

  const dataOptions = new Set(variations.map(dataSortKey)).size;
  const dayOptions = new Set(variations.map((variation) => variation.days))
    .size;
  if (combinations.size !== dataOptions * dayOptions) {
    violations.push(
      `is not a full grid: ${dataOptions} data x ${dayOptions} day options but ${combinations.size} variations`,
    );
  }
  if (dayOptions < MIN_DAY_OPTIONS) {
    violations.push(
      `has ${dayOptions} day option, needs at least ${MIN_DAY_OPTIONS}`,
    );
  }

  if (rules.maxPriceRatio !== null) {
    const { lowest, highest } = priceRange(variations);
    if (highest.greaterThan(lowest.times(rules.maxPriceRatio))) {
      violations.push(
        // 4 places: 7.0003x must not read as 7.00x
        `price ratio ${highest.div(lowest).toFixed(4)}x (${lowest.toFixed(2)} to ${highest.toFixed(2)}) is above ${rules.maxPriceRatio}x`,
      );
    }
  }
  return violations;
}

/** A product listed twice on one channel would be a duplicate listing. */
export function findRepeatedProducts(listings: CheckedListing[]): string[] {
  const seenIn = new Map<string, string>();
  const violations: string[] = [];
  for (const listing of listings) {
    for (const variation of listing.variations) {
      const earlier = seenIn.get(variation.productId);
      if (earlier !== undefined) {
        violations.push(
          `${variation.productCode} is in both "${earlier}" and "${listing.name}"`,
        );
      }
      seenIn.set(variation.productId, listing.name);
    }
  }
  return violations;
}

export function priceRange(variations: { buyerPrice: Decimal }[]): {
  lowest: Decimal;
  highest: Decimal;
} {
  const prices = variations.map((variation) => variation.buyerPrice);
  return {
    lowest: prices.reduce((min, price) => (price.lessThan(min) ? price : min)),
    highest: prices.reduce((max, price) =>
      price.greaterThan(max) ? price : max,
    ),
  };
}
