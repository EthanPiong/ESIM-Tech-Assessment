import { z } from 'zod';

/** POST /orders on our website */
export const websiteOrderSchema = z.strictObject({
  requestId: z.string().min(1).max(80),
  email: z.email().max(255),
  items: z
    .array(
      z.strictObject({
        /** Variation.channelRef, as the website shows it */
        variationRef: z.string().min(1).max(50),
        quantity: z.int().min(1).max(10),
      }),
    )
    .min(1)
    .max(20),
});
export type WebsiteOrderDto = z.output<typeof websiteOrderSchema>;
