import { z } from 'zod';

const amount = z
  .string()
  .regex(/^\d+(\.\d{1,4})?$/, 'must be a decimal amount such as 17.28');

/** A website buyer's refund: the eSIMs and what each gets back */
export const websiteRefundSchema = z.object({
  /** Our own refund id, so a repeated request records one refund */
  refundRef: z.string().min(1).max(80),
  items: z.array(z.object({ esimId: z.uuid(), buyerRefund: amount })).min(1),
});
export type WebsiteRefundRequest = z.output<typeof websiteRefundSchema>;

/** Admin: what the provider credited back for one eSIM; 0 is a valid answer */
export const providerRefundSchema = z.object({ providerRefund: amount });
export type ProviderRefundRequest = z.output<typeof providerRefundSchema>;
