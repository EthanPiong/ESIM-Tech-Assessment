import type { ProviderProduct } from '../dto/provider-product.dto.js';
import type { ProductInput } from '../interfaces/catalog-import.interface.js';

/**
 * Attributes come from the structured fields only. productCode is an opaque
 * key: its format is not documented, so it is never parsed.
 */
export function toProductInput(
  product: ProviderProduct,
  providerCurrency: string,
): ProductInput {
  return {
    code: product.productCode,
    name: product.productName,
    type: product.productType,
    // HK + MO is one destination: "HK-MO"
    destination: [...product.countryCodeList].sort().join('-'),
    dataGb: dataGbOf(product),
    days: product.usagePeriod,
    providerCost: product.netPrice,
    providerCurrency,
  };
}

/**
 * Day pass: the daily allowance (highSpeed), NULL when there is no cap.
 * Data plan: the total allowance (dataTotal).
 */
function dataGbOf(product: ProviderProduct): number | null {
  if (product.productType === 'DATA_PACK') return product.dataTotal ?? null;
  return product.highSpeed ? Number.parseInt(product.highSpeed, 10) : null;
}

/** Day passes without a cap, or with 100GB/day or more, form the unlimited tier. */
export const UNLIMITED_TIER_MIN_GB = 100;

export function isUnlimitedTier(
  product: Pick<ProductInput, 'type' | 'dataGb'>,
): boolean {
  return (
    product.type === 'DAILY_PACK' &&
    (product.dataGb === null || product.dataGb >= UNLIMITED_TIER_MIN_GB)
  );
}
