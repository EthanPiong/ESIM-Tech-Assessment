import type { Channel } from '../../../generated/prisma/client.js';

export interface GenerateResult {
  channel: Channel;
  listings: number;
  discarded: number;
  failed: string[];
}
