import type { Channel } from '../../../generated/prisma/client.js';

export interface PollReport {
  channel: Channel;
  events: number;
  failed: number;
}
