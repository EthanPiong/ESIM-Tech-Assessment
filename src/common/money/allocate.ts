import { currencyMinorUnits } from './currency.js';
import {
  Decimal,
  roundToCurrency,
  toDecimal,
  type DecimalInput,
} from './money.js';

/**
 * Splits `total` across parts in proportion to `weights`, rounding each part
 * to the currency and putting the rounding difference on the last part, so
 * the parts add up to the total exactly (10.00 over 3 equal
 * parts is 3.33 + 3.33 + 3.34).
 */
export function allocate(
  total: DecimalInput,
  weights: DecimalInput[],
  currency: string,
): Decimal[] {
  if (weights.length === 0) return [];
  const amount = roundToCurrency(total, currency);
  const weightSum = weights.reduce<Decimal>(
    (sum, weight) => sum.plus(weight),
    toDecimal('0'),
  );
  const parts: Decimal[] = [];
  let assigned = toDecimal('0');
  weights.forEach((weight, index) => {
    if (index === weights.length - 1) {
      parts.push(amount.minus(assigned));
      return;
    }
    const share = weightSum.isZero()
      ? amount.div(weights.length)
      : amount.times(weight).div(weightSum);
    const rounded = share.toDecimalPlaces(
      currencyMinorUnits(currency),
      Decimal.ROUND_HALF_EVEN,
    );
    parts.push(rounded);
    assigned = assigned.plus(rounded);
  });
  return parts;
}

/** Platform amounts in minor units, e.g. Lazada cents: 1999 MYR cents = 19.99 (R7). */
export function fromMinorUnits(
  minorUnits: number | string,
  currency: string,
): Decimal {
  return toDecimal(String(minorUnits)).div(
    toDecimal('10').pow(currencyMinorUnits(currency)),
  );
}
