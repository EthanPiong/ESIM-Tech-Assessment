import { providerProductSchema } from '../../../src/modules/catalog/dto/provider-product.dto.js';
import {
  isUnlimitedTier,
  toProductInput,
} from '../../../src/modules/catalog/helpers/product-attributes.js';

const dayPass = {
  productCode: 'A-0136-ES-AU-ab2-D-13D/60D-1GB',
  productName: '[eSIM] Hong Kong & Macau 1GB/Day 13 Days (60-Day Validity)',
  productType: 'DAILY_PACK',
  countryCodeList: ['MO', 'HK'],
  netPrice: '6.72',
  usagePeriod: 13,
  highSpeed: '1GB',
};

function toInput(record: object) {
  return toProductInput(providerProductSchema.parse(record), 'USD');
}

describe('toProductInput', () => {
  it('maps a day pass from its structured fields', () => {
    expect(toInput(dayPass)).toEqual({
      code: dayPass.productCode,
      name: dayPass.productName,
      type: 'DAILY_PACK',
      destination: 'HK-MO',
      dataGb: 1,
      days: 13,
      providerCost: '6.72',
      providerCurrency: 'USD',
    });
  });

  it('stores a day pass without highSpeed as unlimited (NULL)', () => {
    const { highSpeed: _removed, ...unlimited } = dayPass;
    expect(toInput(unlimited).dataGb).toBeNull();
  });

  it('takes dataTotal for a data plan', () => {
    const dataPlan = {
      ...dayPass,
      productType: 'DATA_PACK',
      dataTotal: 5,
      dataUnit: 'GB',
      highSpeed: undefined,
    };
    expect(toInput(dataPlan)).toMatchObject({ type: 'DATA_PACK', dataGb: 5 });
  });

  it('does not read productCode: a changed code keeps the same attributes (C6)', () => {
    const original = toInput(dayPass);
    const renamed = toInput({ ...dayPass, productCode: 'X-99D/1D-50GB' });
    expect({ ...renamed, code: original.code }).toEqual(original);
  });
});

describe('isUnlimitedTier', () => {
  it.each([
    [null, true],
    [100, true],
    [3, false],
  ])('day pass with dataGb %s is unlimited: %s', (dataGb, expected) => {
    expect(isUnlimitedTier({ type: 'DAILY_PACK', dataGb })).toBe(expected);
  });

  it('never puts a data plan in the unlimited tier', () => {
    expect(isUnlimitedTier({ type: 'DATA_PACK', dataGb: 100 })).toBe(false);
  });
});

describe('providerProductSchema', () => {
  it.each([
    ['netPrice must be a positive decimal', { ...dayPass, netPrice: '-1.00' }],
    ['netPrice must be greater than 0', { ...dayPass, netPrice: '0' }],
    ['a data plan needs dataTotal', { ...dayPass, productType: 'DATA_PACK' }],
    ['must be ISO 3166 codes', { ...dayPass, countryCodeList: ['hk'] }],
  ])('rejects a bad row: %s', (message, record) => {
    const result = providerProductSchema.safeParse(record);
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toContain(message);
  });
});
