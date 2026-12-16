import { parseCatalogFile } from '../../../src/modules/catalog/helpers/catalog-file-parser.js';

describe('parseCatalogFile', () => {
  it('keeps netPrice as the exact JSON source text', () => {
    const [record] = parseCatalogFile(
      '{"data":{"list":[{"productCode":"A","netPrice":0.10000000000000001}]}}',
    ) as { netPrice: string }[];
    expect(record.netPrice).toBe('0.10000000000000001');
  });

  it('accepts a bare JSON list', () => {
    expect(parseCatalogFile('[{"productCode":"A"}]')).toHaveLength(1);
  });

  it('refuses JSON without a product list', () => {
    expect(() => parseCatalogFile('{"code":"0000"}')).toThrow(
      /data: \{ list \}/,
    );
  });
});
