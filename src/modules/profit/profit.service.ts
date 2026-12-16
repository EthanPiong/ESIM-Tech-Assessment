import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppLogger } from '../../common/logger/app-logger.service.js';
import type { Env } from '../../config/env.schema.js';
import {
  CHANNEL_REGISTRY,
  type ChannelRegistry,
} from '../channels/interfaces/channel-adapter.interface.js';
import { calculateOrderProfit } from './helpers/profit-calculator.js';
import { buildProfitReport, type ReportRow } from './helpers/profit-report.js';
import { endOfDay, nextDay, startOfDay } from './helpers/report-days.js';
import { ProfitRepository, type OrderForProfit } from './profit.repository.js';
import { type OrderProfitLine } from './interfaces/order-profit-line.interface.js';

const PAYOUT_BATCH = 100;

@Injectable()
export class ProfitService {
  constructor(
    private readonly profits: ProfitRepository,
    @Inject(CHANNEL_REGISTRY) private readonly channels: ChannelRegistry,
    private readonly config: ConfigService<Env, true>,
    private readonly logger: AppLogger,
  ) {}

  async orderProfit(orderId: string): Promise<OrderProfitLine> {
    const order = await this.profits.findOrder(orderId);
    if (!order) throw new NotFoundException(`Order ${orderId} not found`);
    return toLine(order);
  }

  async allOrderProfits(): Promise<OrderProfitLine[]> {
    return (await this.profits.findOrders()).map(toLine);
  }

  /**
   * Days (YYYY-MM-DD, both inclusive) are the shop's days in
   * REPORT_TIME_ZONE, the same days the rows are grouped by.
   */
  async report(fromDay: string, toDay: string): Promise<ReportRow[]> {
    const timeZone = this.config.get('REPORT_TIME_ZONE', { infer: true });
    const rows: ReportRow[] = [];
    // One day at a time, so a long range never holds all its orders in memory
    for (let day = fromDay; day <= toDay; day = nextDay(day)) {
      const orders = await this.profits.findOrders(
        startOfDay(day, timeZone),
        endOfDay(day, timeZone),
      );
      rows.push(
        ...buildProfitReport(
          orders.map((order) => ({
            orderTime: order.orderTime,
            channel: order.channel,
            profit: calculateOrderProfit(toInput(order)),
          })),
          timeZone,
        ),
      );
    }
    return rows;
  }

  /**
   * Reads what each channel settled for paid orders. The same
   * settlement read twice stores the same amount (F5). Channels without
   * `getPayout` (the website) are skipped.
   */
  async refreshPayouts(): Promise<{ checked: number; settled: number }> {
    const settling = [...this.channels.values()].filter(
      (adapter) => 'getPayout' in adapter,
    );
    const orders = await this.profits.findUnsettled(
      settling.map((adapter) => adapter.channel),
      PAYOUT_BATCH,
    );
    let settled = 0;
    for (const order of orders) {
      try {
        const payout = await this.channels.get(order.channel)!.getPayout!(
          order.channelRef,
          order.orderTime,
        );
        if (payout === null) continue;
        await this.profits.savePayout(order.id, payout);
        settled++;
      } catch (error) {
        this.logger.pino.error(
          { err: error, stage: 'PAYOUT', orderId: order.id },
          'could not read the settlement',
        );
      }
    }
    return { checked: orders.length, settled };
  }
}

function toInput(order: OrderForProfit) {
  return {
    status: order.status,
    channelCurrency: order.channelCurrency,
    providerCurrency: order.providerCurrency,
    exchangeRate: order.exchangeRate,
    buyerTotal: order.buyerTotal,
    channelPayout: order.channelPayout,
    items: order.items.map((item) => ({
      destination: item.variation.product.destination,
      buyerPrice: item.buyerPrice,
      quantity: item.quantity,
      providerCost: item.providerCost,
      esims: item.esims.map((esim) => ({
        id: esim.id,
        issued: esim.qrCode !== null,
        refund: esim.refundItems[0] ?? null,
      })),
    })),
  };
}

function toLine(order: OrderForProfit): OrderProfitLine {
  const { items: _items, ...profit } = calculateOrderProfit(toInput(order));
  return {
    orderId: order.id,
    channel: order.channel,
    channelRef: order.channelRef,
    status: order.status,
    orderTime: order.orderTime,
    ...profit,
  };
}
