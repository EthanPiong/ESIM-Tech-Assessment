import {
  roundToCurrency,
  toDecimal,
  type Decimal,
} from '../../../common/money/money.js';
import type { Channel } from '../../../generated/prisma/client.js';
import type { OrderProfit } from './profit-calculator.js';

export interface ReportOrder {
  orderTime: Date;
  channel: Channel;
  profit: OrderProfit;
}

export interface ReportRow {
  day: string;
  channel: Channel;
  destination: string;
  currency: string;
  orders: number;
  esimsSold: number;
  esimsRefunded: number;
  /** Refunded eSIMs / sold eSIMs, 4 decimals */
  refundRate: string;
  revenue: string;
  profit: string;
  /** Orders still waiting for a provider refund amount: their profit may change */
  pendingOrders: number;
}

/**
 * Profit by day x channel x destination x currency. Amounts in
 * different currencies are never added together; the day follows the
 * report time zone, because "yesterday" means the shop's yesterday.
 */
export function buildProfitReport(
  orders: ReportOrder[],
  timeZone: string,
): ReportRow[] {
  const dayOf = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const groups = new Map<
    string,
    Omit<
      ReportRow,
      'refundRate' | 'revenue' | 'profit' | 'orders' | 'pendingOrders'
    > & {
      orderIds: Set<number>;
      pendingIds: Set<number>;
      revenue: Decimal;
      profit: Decimal;
    }
  >();

  orders.forEach((order, orderIndex) => {
    const day = dayOf.format(order.orderTime);
    for (const item of order.profit.items) {
      const key = [
        day,
        order.channel,
        item.destination,
        order.profit.channelCurrency,
      ].join('|');
      const group = groups.get(key) ?? {
        day,
        channel: order.channel,
        destination: item.destination,
        currency: order.profit.channelCurrency,
        esimsSold: 0,
        esimsRefunded: 0,
        orderIds: new Set<number>(),
        pendingIds: new Set<number>(),
        revenue: toDecimal('0'),
        profit: toDecimal('0'),
      };
      group.orderIds.add(orderIndex);
      if (!order.profit.final) group.pendingIds.add(orderIndex);
      group.esimsSold += item.esimsSold;
      group.esimsRefunded += item.esimsRefunded;
      group.revenue = group.revenue.plus(item.revenue);
      group.profit = group.profit.plus(item.profit);
      groups.set(key, group);
    }
  });

  return [...groups.values()]
    .map(({ orderIds, pendingIds, revenue, profit, ...group }) => ({
      ...group,
      orders: orderIds.size,
      pendingOrders: pendingIds.size,
      refundRate:
        group.esimsSold === 0
          ? '0'
          : toDecimal(String(group.esimsRefunded))
              .div(group.esimsSold)
              .toFixed(4),
      revenue: roundToCurrency(revenue, group.currency).toFixed(),
      profit: roundToCurrency(profit, group.currency).toFixed(),
    }))
    .sort(
      (left, right) =>
        left.day.localeCompare(right.day) ||
        left.channel.localeCompare(right.channel) ||
        left.destination.localeCompare(right.destination) ||
        left.currency.localeCompare(right.currency),
    );
}
