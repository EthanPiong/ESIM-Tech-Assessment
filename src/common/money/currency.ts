/**
 * Minor units (digits after the decimal point) per ISO 4217, maintained by
 * SIX Group: https://www.six-group.com/en/products-services/financial-information/data-standards.html
 *
 * Written as a constant on purpose (doc/02 section 2.4): JavaScript's Intl
 * disagrees with ISO for some codes (Intl gives IDR 0 digits, ISO says 2).
 * The list covers the currencies this shop deals in and the region around it;
 * supporting a new currency means adding one line here plus an exchange rate.
 */
export const CURRENCY_MINOR_UNITS: Readonly<Record<string, number>> = {
  USD: 2,
  MYR: 2,
  SGD: 2,
  THB: 2,
  IDR: 2,
  PHP: 2,
  VND: 0,
  BND: 2,
  KHR: 2,
  LAK: 2,
  MMK: 2,
  HKD: 2,
  MOP: 2,
  CNY: 2,
  TWD: 2,
  JPY: 0,
  KRW: 0,
  INR: 2,
  AUD: 2,
  NZD: 2,
  EUR: 2,
  GBP: 2,
  CHF: 2,
  AED: 2,
  SAR: 2,
  BHD: 3,
  KWD: 3,
};

export function isKnownCurrency(code: string): boolean {
  return Object.hasOwn(CURRENCY_MINOR_UNITS, code);
}

export function currencyMinorUnits(code: string): number {
  const minorUnits = CURRENCY_MINOR_UNITS[code];
  if (minorUnits === undefined) {
    throw new Error(
      `Unknown currency code ${code}: add it to CURRENCY_MINOR_UNITS`,
    );
  }
  return minorUnits;
}
