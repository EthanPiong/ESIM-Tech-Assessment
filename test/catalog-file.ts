import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const CATALOG_JSON_PATH = fileURLToPath(
  new URL('../question/provider-products.json', import.meta.url),
);

export function readCatalogJson(): string {
  return readFileSync(CATALOG_JSON_PATH, 'utf8');
}
