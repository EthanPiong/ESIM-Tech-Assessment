import { readFileSync } from 'node:fs';

interface Field {
  model: string;
  name: string;
  type: string;
  line: string;
}

const schema = readFileSync('prisma/schema.prisma', 'utf8');
const blocks = [...schema.matchAll(/^(model|enum) (\w+) \{([\s\S]*?)^\}/gm)];
const models = blocks
  .filter(([, kind]) => kind === 'model')
  .map(([, , name]) => name);
const fields: Field[] = blocks
  .filter(([, kind]) => kind === 'model')
  .flatMap(([, , model, body]) =>
    body
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => /^[a-z]\w*\s+\w/.test(line))
      .map((line) => {
        const [name, type] = line.split(/\s+/);
        return { model, name, type: type.replace(/[?[\]]/g, ''), line };
      }),
  );
const enumValues = blocks
  .filter(([, kind]) => kind === 'enum')
  .flatMap(([, , , body]) =>
    body
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => /^[A-Z_]+$/.test(line)),
  );
const moneyFields = fields.filter((field) =>
  field.line.includes('@db.Decimal(14, 4)'),
);

/**
 * Where each amount's currency lives (doc/02 section 2.4). A new money
 * column fails this test until someone writes down its currency.
 */
const CURRENCY_OF: Record<string, string> = {
  'Product.providerCost': 'Product.providerCurrency',
  'Variation.manualBuyerPrice': 'Listing.channelCurrency',
  'Variation.channelBuyerPrice': 'Listing.channelCurrency',
  'Order.buyerTotal': 'Order.channelCurrency',
  'Order.channelPayout': 'Order.channelCurrency',
  'OrderItem.buyerPrice': 'Order.channelCurrency',
  'OrderItem.providerCost': 'Order.providerCurrency',
  'RefundItem.buyerRefund': 'Order.channelCurrency',
  'RefundItem.providerRefund': 'Order.providerCurrency',
};

describe('money columns', () => {
  it('no Float anywhere', () => {
    expect(fields.filter((field) => field.type === 'Float')).toEqual([]);
  });

  it('amounts are Decimal(14,4), rates Decimal(18,8)', () => {
    const decimals = fields.filter((field) => field.type === 'Decimal');
    for (const field of decimals) {
      const expected = /rate$/i.test(field.name)
        ? '@db.Decimal(18, 8)'
        : '@db.Decimal(14, 4)';
      expect(field.line, `${field.model}.${field.name}`).toContain(expected);
    }
  });

  it('every amount has a known currency column', () => {
    const fieldNames = new Set(
      fields.map((field) => `${field.model}.${field.name}`),
    );
    for (const field of moneyFields) {
      const currency = CURRENCY_OF[`${field.model}.${field.name}`];
      expect(
        currency,
        `${field.model}.${field.name} needs a currency`,
      ).toBeDefined();
      expect(fieldNames.has(currency), currency).toBe(true);
    }
  });
});

describe('schema naming', () => {
  const names = [
    ...models,
    ...fields.map((field) => field.name),
    ...enumValues,
  ];

  it('no past or future tense, no generic tier columns', () => {
    expect(
      names.filter(
        (name) =>
          /(ed|At|ED)$/.test(name) ||
          /will/i.test(name) ||
          /tier\d/i.test(name),
      ),
    ).toEqual([]);
  });

  it('amount names say whose amount it is, without currency codes', () => {
    for (const field of moneyFields) {
      expect(field.name).not.toMatch(/myr|usd|sgd/i);
      expect(['price', 'cost', 'amount', 'total']).not.toContain(field.name);
    }
  });

  it('sources are only channel or provider (doc/02 section 2.0)', () => {
    expect(
      names.filter((name) => /platform|external|sale/i.test(name)),
    ).toEqual([]);
  });
});

describe('no channel-specific tables or columns', () => {
  it('channel names only appear as Channel enum values', () => {
    const named = [...models, ...fields.map((field) => field.name)].filter(
      (name) => /shopee|lazada|website/i.test(name),
    );
    expect(named).toEqual([]);
  });
});

describe('the nine tables of doc/02', () => {
  it('has exactly these models', () => {
    expect(models.sort()).toEqual(
      [
        'ExchangeRate',
        'Listing',
        'Order',
        'OrderItem',
        'Product',
        'Refund',
        'RefundItem',
        'Esim',
        'Variation',
      ].sort(),
    );
  });
});
