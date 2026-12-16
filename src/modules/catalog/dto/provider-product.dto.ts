import { z } from 'zod';

/**
 * One product row as the provider sends it (provider-api 4.1 ProductInfo).
 * Only the fields this system uses are checked; others are ignored.
 * netPrice arrives as the exact source text, never as a float.
 */
export const providerProductSchema = z
  .object({
    productCode: z.string().trim().min(1, 'productCode is missing').max(100),
    productName: z.string().trim().min(1, 'productName is missing').max(200),
    productType: z.enum(['DAILY_PACK', 'DATA_PACK']),
    countryCodeList: z
      .array(z.string().regex(/^[A-Z]{2}$/, 'must be ISO 3166 codes'))
      .min(1),
    netPrice: z
      .union([z.string(), z.number()])
      .transform(String)
      .pipe(
        z
          .string()
          .regex(/^\d+(\.\d+)?$/, 'netPrice must be a positive decimal')
          .refine(
            (price) => Number(price) > 0,
            'netPrice must be greater than 0',
          ),
      ),
    usagePeriod: z.coerce.number().int().min(1),
    dataTotal: z.coerce.number().int().min(1).optional(),
    dataUnit: z.string().optional(),
    highSpeed: z
      .string()
      .regex(/^\d+GB$/, 'highSpeed must look like 1GB')
      .optional(),
  })
  .superRefine((product, context) => {
    if (product.productType === 'DATA_PACK') {
      if (product.dataTotal === undefined) {
        context.addIssue({
          code: 'custom',
          message: 'a data plan needs dataTotal',
        });
      }
      if (product.dataUnit !== 'GB') {
        context.addIssue({ code: 'custom', message: 'dataUnit must be GB' });
      }
    }
  });

export type ProviderProduct = z.output<typeof providerProductSchema>;
