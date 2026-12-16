import { Prisma } from '../../generated/prisma/client.js';
import { currencyMinorUnits } from './currency.js';

export const Decimal = Prisma.Decimal;
export type Decimal = Prisma.Decimal;

/** Accepts only exact inputs: a Decimal or a decimal string, never a JS float. */
export type DecimalInput = Decimal | string;

export function toDecimal(value: DecimalInput): Decimal {
  return new Decimal(value);
}

/**
 * Rounds once, at the end, to the currency's minor units with HALF_EVEN
 * (banker's rounding), so rounding errors cancel out instead of drifting
 * up.
 */
export function roundToCurrency(
  amount: DecimalInput,
  currency: string,
): Decimal {
  return toDecimal(amount).toDecimalPlaces(
    currencyMinorUnits(currency),
    Decimal.ROUND_HALF_EVEN,
  );
}

/** Fixed-point text with exactly the currency's digits, e.g. "17.28". */
export function formatAmount(amount: DecimalInput, currency: string): string {
  return roundToCurrency(amount, currency).toFixed(
    currencyMinorUnits(currency),
  );
}
