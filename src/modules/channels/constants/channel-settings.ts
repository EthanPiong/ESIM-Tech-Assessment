import type { Env } from '../../../config/env.schema.js';
import { Channel } from '../../../generated/prisma/enums.js';

/** Every channel we sell on, from the schema's enum: a new channel appears here by itself */
export const CHANNELS: readonly Channel[] = Object.values(Channel);

/** Which setting holds each channel's selling currency */
export const CHANNEL_CURRENCY_SETTING = {
  WEBSITE: 'CHANNEL_CURRENCY_WEBSITE',
  SHOPEE: 'CHANNEL_CURRENCY_SHOPEE',
  LAZADA: 'CHANNEL_CURRENCY_LAZADA',
} as const satisfies Record<Channel, keyof Env>;

/** How reports and LISTINGS.md name each channel */
export const CHANNEL_TITLES = {
  WEBSITE: 'Website',
  SHOPEE: 'Shopee MY',
  LAZADA: 'Lazada MY',
} as const satisfies Record<Channel, string>;
