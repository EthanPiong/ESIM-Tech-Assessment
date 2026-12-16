import type { OrderStatus } from '../../../generated/prisma/client.js';

export interface IntakeResult {
  orderId: string | null;
  status: OrderStatus | null;
  created: boolean;
}
