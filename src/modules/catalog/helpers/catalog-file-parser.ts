type JsonReviver = (
  key: string,
  value: unknown,
  context?: { source?: string },
) => unknown;

/**
 * Turns the catalogue file into raw records. Accepts the provider's full
 * response ({ data: { list } }) or a bare list.
 */
export function parseCatalogFile(content: string): unknown[] {
  // Keep netPrice as its exact source text ("6.72"), so it never passes
  // through a JS float on the way to Decimal
  const keepPriceText: JsonReviver = (key, value, context) =>
    key === 'netPrice' && typeof value === 'number' && context?.source
      ? context.source
      : value;
  const parsed: unknown = JSON.parse(
    content,
    keepPriceText as Parameters<typeof JSON.parse>[1],
  );

  if (Array.isArray(parsed)) return parsed;
  const list = (parsed as { data?: { list?: unknown } } | null)?.data?.list;
  if (Array.isArray(list)) return list;
  throw new Error(
    'JSON must be the provider response { data: { list } } or a list of products',
  );
}
