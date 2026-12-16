import { toDecimal } from '../../../common/money/money.js';
import type { ProductInput } from '../interfaces/catalog-import.interface.js';
import { UNLIMITED_TIER_MIN_GB } from './product-attributes.js';

/**
 * Data oddities worth a human look; they do not block the import.
 * Returns warnings keyed by product code.
 */
export function findCatalogWarnings(
  products: ProductInput[],
): Map<string, string[]> {
  const warnings = new Map<string, string[]>();
  const add = (code: string, message: string) =>
    warnings.set(code, [...(warnings.get(code) ?? []), message]);

  for (const product of products) {
    if (
      product.type === 'DAILY_PACK' &&
      product.dataGb !== null &&
      product.dataGb >= UNLIMITED_TIER_MIN_GB
    ) {
      add(
        product.code,
        `${product.dataGb}GB/day is sold in the unlimited tier and shown as "${product.dataGb}GB/Day"`,
      );
    }
  }

  // A longer plan with the same data should not cost less than a shorter one
  const sameAllowance = new Map<string, ProductInput[]>();
  for (const product of products) {
    const key = `${product.destination}|${product.type}|${product.dataGb ?? 'unlimited'}`;
    sameAllowance.set(key, [...(sameAllowance.get(key) ?? []), product]);
  }
  for (const group of sameAllowance.values()) {
    const byDays = [...group].sort((left, right) => left.days - right.days);
    for (let index = 1; index < byDays.length; index++) {
      const shorter = byDays[index - 1];
      const longer = byDays[index];
      if (toDecimal(shorter.providerCost).greaterThan(longer.providerCost)) {
        add(
          shorter.code,
          `price inversion: ${shorter.days} days costs ${shorter.providerCost}, more than ${longer.days} days at ${longer.providerCost} (kept)`,
        );
      }
    }
  }
  return warnings;
}
