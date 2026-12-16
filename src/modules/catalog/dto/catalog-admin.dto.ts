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
export const manualPriceSchema = z.object({
  manualBuyerPrice: amount.nullable(),
  confirmWarnings: z.array(z.enum(PRICE_WARNING_CODES)).default([]),
});
export type ManualPriceRequest = z.output<typeof manualPriceSchema>;

export const exchangeRateSchema = z.object({
  fromCurrency: z.string().regex(/^[A-Z]{3}$/),
  toCurrency: z.string().regex(/^[A-Z]{3}$/),
  rate: z
    .string()
    .regex(/^\d+(\.\d{1,8})?$/)
    .refine((rate) => Number(rate) > 0, 'must be above 0'),
});
export type ExchangeRateRequest = z.output<typeof exchangeRateSchema>;

/** One channel's listings */
export const listingsQuerySchema = z.object({
  channel: z.enum(Channel),
});
export type ListingsQuery = z.output<typeof listingsQuerySchema>;
