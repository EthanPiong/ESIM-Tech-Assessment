import type { Decimal } from '../../../common/money/money.js';
import type { ProductType } from '../../../generated/prisma/client.js';
import {
  dataOptionLabel,
  dataSortKey,
  dayOptionLabel,
} from './listing-options.js';

/**
 * Prices that are allowed but look wrong. Unlike a rule violation (refused
 * outright), an admin may keep them, but only by naming each code
 * (confirmWarnings), so confirming one never lets another through.
 */
export const PRICE_WARNING_CODES = ['BELOW_COST', 'PRICE_INVERSION'] as const;
export type PriceWarningCode = (typeof PRICE_WARNING_CODES)[number];

export interface PriceWarning {
  code: PriceWarningCode;
  message: string;
  /** The variations the warning is about */
  productCodes: string[];
}

export interface PricedOption {
  productCode: string;
  type: ProductType;
  dataGb: number | null;
  days: number;
  buyerPrice: Decimal;
  /** What the eSIM costs us, in the channel currency (cost x rate) */
  cost: Decimal;
}

/**
 * Checks the prices inside one listing:
 * - BELOW_COST: we lose money on every sale;
 * - PRICE_INVERSION: an option that gives no more data and no more days
 *   costs more than another one (the provider's China 1GB plan costs more
 *   for 5 days than for 7). A buyer would always pick the other one.
 */
export function findPriceWarnings(options: PricedOption[]): PriceWarning[] {
  const warnings: PriceWarning[] = [];
  for (const option of options) {
    if (option.buyerPrice.lessThan(option.cost)) {
      warnings.push({
        code: 'BELOW_COST',
        message: `${describe(option)} at ${option.buyerPrice.toFixed(2)} is below its cost ${option.cost.toFixed(2)}`,
        productCodes: [option.productCode],
      });
    }
  }
  for (const smaller of options) {
    for (const bigger of options) {
      if (smaller === bigger || !givesNoMore(smaller, bigger)) continue;
      if (smaller.buyerPrice.greaterThan(bigger.buyerPrice)) {
        warnings.push({
          code: 'PRICE_INVERSION',
          message: `${describe(smaller)} at ${smaller.buyerPrice.toFixed(2)} costs more than ${describe(bigger)} at ${bigger.buyerPrice.toFixed(2)}`,
          productCodes: [smaller.productCode, bigger.productCode],
        });
      }
    }
  }
  return warnings;
}

/** No more data and no more days, and not the same option */
function givesNoMore(smaller: PricedOption, bigger: PricedOption): boolean {
  const lessData = dataSortKey(smaller) <= dataSortKey(bigger);
  const fewerDays = smaller.days <= bigger.days;
  const same =
    dataSortKey(smaller) === dataSortKey(bigger) &&
    smaller.days === bigger.days;
  return lessData && fewerDays && !same;
}

function describe(option: PricedOption): string {
  return `${dataOptionLabel(option)} ${dayOptionLabel(option.days)} (${option.productCode})`;
}
