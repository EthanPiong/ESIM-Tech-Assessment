import { readFileSync } from 'node:fs';
import { parseCatalogFile } from '../../src/modules/catalog/helpers/catalog-file-parser.js';
import { providerProductSchema } from '../../src/modules/catalog/dto/provider-product.dto.js';
import { toProductInput } from '../../src/modules/catalog/helpers/product-attributes.js';
import { calculateBuyerPrice } from '../../src/modules/pricing/helpers/buyer-price.js';
import type { GroupableProduct } from '../../src/modules/catalog/grouping/listing-planner.js';

/**
 * Test helper: the brief's 570 products priced with the brief's rule
 * (cost x 1.5 at 1 USD = 4.00 MYR), without a database.
 */
export function loadBriefProducts(): GroupableProduct[] {
  const content = readFileSync(
    new URL('../../question/provider-products.json', import.meta.url),
    'utf8',
  );
  return parseCatalogFile(content).map((record) => {
    const input = toProductInput(providerProductSchema.parse(record), 'USD');
    return {
      ...input,
      id: input.code,
      buyerPrice: calculateBuyerPrice({
        providerCost: input.providerCost,
        exchangeRate: '4.00',
        markup: '1.5',
        channelCurrency: 'MYR',
      }),
    };
  });
}
