import type { Decimal } from '../../../common/money/money.js';
import type { ProductType } from '../../../generated/prisma/client.js';
import type { ListingRules } from '../../channels/constants/channel-rules.js';
import { isUnlimitedTier } from '../helpers/product-attributes.js';
import {
  dataSortKey,
  listingName,
  MIN_DAY_OPTIONS,
  type ProductOptions,
} from './listing-options.js';
import { partitionGrid, type Rectangle } from './rectangle-partition.js';

export interface GroupableProduct extends ProductOptions {
  id: string;
  code: string;
  /** Final buyer price on this channel: rounded, manual price if set */
  buyerPrice: Decimal;
}

export interface PlannedListing {
  name: string;
  destination: string;
  type: ProductType;
  /** Sorted by data, then days */
  products: GroupableProduct[];
}

export interface DiscardedProduct {
  product: GroupableProduct;
  reason: string;
}

export interface ListingPlan {
  listings: PlannedListing[];
  discarded: DiscardedProduct[];
}

/**
 * Groups one channel's products into listings. Each destination +
 * type is a grid of data options x day options, split into full rectangles
 * that meet the channel rules. Input order does not matter: everything is
 * sorted before solving, so the same products always give the same plan.
 */
export function planListings(
  products: GroupableProduct[],
  rules: ListingRules,
): ListingPlan {
  const units = new Map<string, GroupableProduct[]>();
  for (const product of products) {
    const key = `${product.destination}|${product.type}`;
    units.set(key, [...(units.get(key) ?? []), product]);
  }

  const plan: ListingPlan = { listings: [], discarded: [] };
  for (const key of [...units.keys()].sort()) {
    const unitPlan = planUnit(units.get(key) ?? [], rules);
    plan.listings.push(...unitPlan.listings);
    plan.discarded.push(...unitPlan.discarded);
  }
  return plan;
}

function planUnit(
  products: GroupableProduct[],
  rules: ListingRules,
): ListingPlan {
  const dataRows = uniqueSorted(products.map(dataSortKey));
  const dayColumns = uniqueSorted(products.map((product) => product.days));
  const cells = new Map<string, GroupableProduct>();
  const discarded: DiscardedProduct[] = [];
  for (const product of [...products].sort((left, right) =>
    left.code.localeCompare(right.code),
  )) {
    const cellKey = `${dataSortKey(product)}|${product.days}`;
    const taken = cells.get(cellKey);
    if (taken) {
      discarded.push({
        product,
        reason: `same data and days as ${taken.code}`,
      });
    } else {
      cells.set(cellKey, product);
    }
  }
  const cellAt = (row: number, column: number) =>
    cells.get(`${dataRows[row]}|${dayColumns[column]}`);
  const productsIn = (rectangle: Rectangle): GroupableProduct[] => {
    const inside: GroupableProduct[] = [];
    for (let row = rectangle.rowStart; row <= rectangle.rowEnd; row++) {
      for (
        let column = rectangle.columnStart;
        column <= rectangle.columnEnd;
        column++
      ) {
        const product = cellAt(row, column);
        if (product) inside.push(product);
      }
    }
    return inside;
  };

  const allowed = new Map<string, boolean>();
  const partition = partitionGrid({
    rowCount: dataRows.length,
    columnCount: dayColumns.length,
    hasCell: (row, column) => cellAt(row, column) !== undefined,
    isAllowed: (rectangle) => {
      const key = `${rectangle.rowStart},${rectangle.rowEnd},${rectangle.columnStart},${rectangle.columnEnd}`;
      let result = allowed.get(key);
      if (result === undefined) {
        result = isAllowedListing(rectangle, productsIn(rectangle), rules);
        allowed.set(key, result);
      }
      return result;
    },
    isMixed: (rectangle) => {
      const inside = productsIn(rectangle);
      return inside.some(isUnlimitedTier) && !inside.every(isUnlimitedTier);
    },
  });

  const listed = new Set<string>();
  const listings = partition.rectangles.map((rectangle) => {
    const inside = productsIn(rectangle);
    inside.forEach((product) => listed.add(product.id));
    const first = inside[0];
    const dataOptions = uniqueSorted(inside.map(dataSortKey)).map((key) => ({
      dataGb: Number.isFinite(key) ? key : null,
    }));
    return {
      name: listingName(
        first.destination,
        first.type,
        dataOptions,
        uniqueSorted(inside.map((product) => product.days)),
      ),
      destination: first.destination,
      type: first.type,
      products: inside,
    };
  });

  for (const product of cells.values()) {
    if (!listed.has(product.id)) {
      discarded.push({ product, reason: describeLimits(rules) });
    }
  }
  return { listings, discarded };
}

function isAllowedListing(
  rectangle: Rectangle,
  inside: GroupableProduct[],
  rules: ListingRules,
): boolean {
  const width = rectangle.columnEnd - rectangle.columnStart + 1;
  const height = rectangle.rowEnd - rectangle.rowStart + 1;
  if (inside.length !== width * height) return false; // a missing product: not a full rectangle
  if (width < MIN_DAY_OPTIONS) return false;
  if (rules.maxVariations !== null && inside.length > rules.maxVariations)
    return false;
  if (rules.maxPriceRatio !== null) {
    const prices = inside.map((product) => product.buyerPrice);
    const lowest = prices.reduce((min, price) =>
      price.lessThan(min) ? price : min,
    );
    const highest = prices.reduce((max, price) =>
      price.greaterThan(max) ? price : max,
    );
    if (highest.greaterThan(lowest.times(rules.maxPriceRatio))) return false;
  }
  return true;
}

function describeLimits(rules: ListingRules): string {
  const limits = [
    `at least ${MIN_DAY_OPTIONS} day options`,
    'a full data x days grid',
  ];
  if (rules.maxVariations !== null)
    limits.push(`at most ${rules.maxVariations} variations`);
  if (rules.maxPriceRatio !== null)
    limits.push(`price ratio at most ${rules.maxPriceRatio}x`);
  return `fits no listing with ${limits.join(', ')}`;
}

function uniqueSorted(values: number[]): number[] {
  return [...new Set(values)].sort((left, right) => left - right);
}
