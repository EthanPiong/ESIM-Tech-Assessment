import type { Decimal, DecimalInput } from '../../../common/money/money.js';
import type { Channel } from '../../../generated/prisma/client.js';

export interface PricedProduct {
  providerCost: DecimalInput;
  providerCurrency: string;
}

/** Everything needed to price variations on one channel, loaded once. */
export interface ChannelPricing {
  channel: Channel;
  channelCurrency: string;
  buyerPrice(
    product: PricedProduct,
    manualBuyerPrice?: DecimalInput | null,
  ): Decimal;
  /** What the product costs us in the channel currency: cost x rate, unrounded */
  costInChannelCurrency(product: PricedProduct): Decimal;
}
