import type { Channel } from '../../../generated/prisma/client.js';

export class InvalidPushSignatureError extends Error {
  constructor(channel: Channel) {
    super(`${channel} push signature does not match`);
    this.name = 'InvalidPushSignatureError';
  }
}
