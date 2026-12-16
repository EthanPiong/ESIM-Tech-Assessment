import { z } from 'zod';

const amount = z
  .string()
  .regex(/^\d+(\.\d{1,4})?$/, 'must be a decimal amount such as 17.28');

/** A website buyer's refund: the eSIMs and what each gets back */
export const websiteRefundSchema = z.strictObject({
  /** Our own refund id, so a repeated request records one refund */
  refundRef: z.string().min(1).max(80),
  items: z
    .array(z.strictObject({ esimId: z.uuid(), buyerRefund: amount }))
    .min(1)
    // The most eSIMs one website order holds: 20 lines x 10 units
    .max(200)
    .refine(
      (items) =>
        new Set(items.map((item) => item.esimId)).size === items.length,
      'must not name an eSIM twice',
    ),
});
export type WebsiteRefundDto = z.output<typeof websiteRefundSchema>;

/** Admin: what the provider credited back for one eSIM; 0 is a valid answer */
export const providerRefundSchema = z.strictObject({ providerRefund: amount });
export type ProviderRefundDto = z.output<typeof providerRefundSchema>;
