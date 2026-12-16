import type { OrderProfit } from '../helpers/profit-calculator.js';

export interface OrderProfitLine extends Omit<OrderProfit, 'items'> {
  orderId: string;
  channel: string;
  channelRef: string;
  status: string;
  orderTime: Date;
}
