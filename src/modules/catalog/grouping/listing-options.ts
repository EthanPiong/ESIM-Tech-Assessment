import type { ProductType } from '../../../generated/prisma/client.js';

export interface ProductOptions {
  type: ProductType;
  destination: string;
  dataGb: number | null;
  days: number;
}

/**
 * Our own rule on top of the channel limits: every listing offers
 * at least 2 day options, so no page sells a single duration.
 */
export const MIN_DAY_OPTIONS = 2;

/** Destinations named for buyers; others fall back to the ISO region name. */
const DESTINATION_NAMES: Readonly<Record<string, string>> = {
  CN: 'China',
  TH: 'Thailand',
  SG: 'Singapore',
  VN: 'Vietnam',
  'HK-MO': 'Hong Kong & Macau',
};

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });

export function destinationName(destination: string): string {
  return (
    DESTINATION_NAMES[destination] ??
    destination
      .split('-')
      .map((code) => regionNames.of(code) ?? code)
      .join(' & ')
  );
}

/** Sort key of the data option: GB, with "no cap" after every capped size. */
export function dataSortKey(product: Pick<ProductOptions, 'dataGb'>): number {
  return product.dataGb ?? Number.POSITIVE_INFINITY;
}

/**
 * The option text buyers pick, derived from product attributes, never stored.
 * HK-MO's 100GB/day stays "100GB/Day": it is sold in the unlimited tier, but
 * the provider caps it, so we do not call it unlimited.
 */
export function dataOptionLabel(
  product: Pick<ProductOptions, 'type' | 'dataGb'>,
): string {
  if (product.type === 'DATA_PACK') return `${product.dataGb}GB`;
  return product.dataGb === null ? 'Unlimited' : `${product.dataGb}GB/Day`;
}

export function dayOptionLabel(days: number): string {
  return days === 1 ? '1 Day' : `${days} Days`;
}

/**
 * Tier order follows the README example: day passes pick data then days,
 * data plans pick days then data.
 */
export function tierNames(type: ProductType): [string, string] {
  return type === 'DAILY_PACK' ? ['Data', 'Days'] : ['Days', 'Data'];
}

/**
 * Listing names in the README style, e.g. "China Daily 1GB/2GB/3GB, 4–12 Days",
 * "China Unlimited Data, 3–20 Days", "China Data Plan 10–50GB, 3–30 Days".
 * Names are unique inside a channel because listings of one destination and
 * type never overlap in both data and days.
 */
export function listingName(
  destination: string,
  type: ProductType,
  dataOptions: Pick<ProductOptions, 'dataGb'>[],
  dayOptions: number[],
): string {
  const place = destinationName(destination);
  const days = `${rangeText(dayOptions.map(String))} ${dayOptions.length === 1 && dayOptions[0] === 1 ? 'Day' : 'Days'}`;
  if (type === 'DATA_PACK') {
    return `${place} Data Plan ${rangeText(dataOptions.map((option) => String(option.dataGb)))}GB, ${days}`;
  }
  if (dataOptions.length === 1 && dataOptions[0].dataGb === null) {
    return `${place} Unlimited Data, ${days}`;
  }
  const data = dataOptions
    .map((option) =>
      option.dataGb === null ? 'Unlimited' : `${option.dataGb}GB`,
    )
    .join('/');
  return `${place} Daily ${data}, ${days}`;
}

function rangeText(values: string[]): string {
  return values.length === 1
    ? values[0]
    : `${values[0]}–${values[values.length - 1]}`;
}
