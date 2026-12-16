import { z } from 'zod';
import { Channel } from '../../../generated/prisma/enums.js';
import { PRICE_WARNING_CODES } from '../grouping/price-warnings.js';

const amount = z
  .string()
  .regex(/^\d+(\.\d{1,4})?$/, 'must be a decimal amount such as 17.28');

/**
 * null removes the manual price: back to cost x rate x markup.
 * confirmWarnings names each warning the admin accepts (see 409 answers).
 */
export const manualPriceSchema = z.strictObject({
  manualBuyerPrice: amount.nullable(),
  confirmWarnings: z
    .array(z.enum(PRICE_WARNING_CODES))
    .max(PRICE_WARNING_CODES.length)
    .refine(
      (codes) => new Set(codes).size === codes.length,
      'must not repeat a code',
    )
    .default([]),
});
export type ManualPriceDto = z.output<typeof manualPriceSchema>;

export const exchangeRateSchema = z.strictObject({
  fromCurrency: z.string().regex(/^[A-Z]{3}$/),
  toCurrency: z.string().regex(/^[A-Z]{3}$/),
  rate: z
    .string()
    .regex(/^\d+(\.\d{1,8})?$/)
    .refine((rate) => Number(rate) > 0, 'must be above 0'),
});
export type ExchangeRateDto = z.output<typeof exchangeRateSchema>;

/** One channel's listings */
export const listingsQuerySchema = z.strictObject({
  channel: z.enum(Channel),
});
export type ListingsQueryDto = z.output<typeof listingsQuerySchema>;
