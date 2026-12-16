import type { Channel } from '../../../generated/prisma/client.js';
import type { PriceWarning } from '../grouping/price-warnings.js';

export interface VariationLine {
  dataOption: string;
  dayOption: string;
  productCode: string;
  buyerPrice: string;
  /** true when an admin price overrides cost x rate x markup */
  manual: boolean;
  variationId: string;
  /** The id the channel knows it by; the website shop sends it when ordering */
  variationRef: string | null;
}

export interface ListingLine {
  name: string;
  tiers: { name: string; options: string[] }[];
  variations: VariationLine[];
  lowestPrice: string;
  highestPrice: string;
  priceRatio: string;
  violations: string[];
  /** Allowed but worth a look: a price below cost, a smaller option costing more */
  warnings: PriceWarning[];
}

export interface ChannelListingReport {
  channel: Channel;
  channelCurrency: string;
  listings: ListingLine[];
  discarded: { productCode: string; reason: string }[];
  /** Problems across listings: products listed twice, coverage gaps */
  violations: string[];
  productCount: number;
}
