import type { Channel } from '../../../generated/prisma/client.js';

/** What one listing may hold on a channel. null = no limit. */
export interface ListingRules {
  /** Variation types per listing, e.g. Tier 1 Data and Tier 2 Days */
  maxTiers: number;
  /** Variations (SKUs) per listing */
  maxVariations: number | null;
  /** Highest buyer price / lowest buyer price inside one listing; "7" allows exactly 7.00x */
  maxPriceRatio: string | null;
}

/**
 * The limits we group by come only from the brief's table (question/README.md,
 * "Catalogue and listings"), which is what the work is judged against.
 *
 * Real platform rules we found but do not enforce, listed in the README
 * assumptions:
 * - Shopee: at most 20 options per tier (unofficial source, doc/05 row 1.7).
 * - Lazada MY: a 7x price ratio error is reported by a third party
 *   (doc/06 row 1.10); the brief says "no limit", so we follow the brief.
 */
export const CHANNEL_LISTING_RULES: Readonly<Record<Channel, ListingRules>> = {
  // Brief: "For our own website there are no restrictions"
  WEBSITE: { maxTiers: 2, maxVariations: null, maxPriceRatio: null },
  // Brief: 2 tiers, 50 SKUs, price range <= 7x (Shopee official: doc/05 row 2.1)
  SHOPEE: { maxTiers: 2, maxVariations: 50, maxPriceRatio: '7' },
  // Brief: 2 tiers, 60 SKUs, no price range limit
  LAZADA: { maxTiers: 2, maxVariations: 60, maxPriceRatio: null },
};
