import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  Channel,
  OrderStatus,
  Prisma,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { DatabaseClient } from '../../prisma/transaction-runner.js';

export interface NewOrder {
  channel: Channel;
  channelRef: string;
  requestHash: string | null;
  status: OrderStatus;
  email: string | null;
  channelCurrency: string;
  buyerTotal: string;
  providerCurrency: string;
  exchangeRate: string;
  orderTime: Date;
  items: {
    channelRef: string;
    variationId: string;
    quantity: number;
    buyerPrice: string;
    providerCost: Prisma.Decimal;
  }[];
}

export const ORDER_VIEW_INCLUDE = {
  items: {
    orderBy: { channelRef: 'asc' },
    include: {
      variation: {
        select: {
          channelRef: true,
          product: { select: { code: true, name: true } },
        },
      },
      esims: { orderBy: { seq: 'asc' }, include: { refundItems: true } },
    },
  },
  refunds: { include: { items: true } },
} as const satisfies Prisma.OrderInclude;

export type OrderView = Prisma.OrderGetPayload<{
  include: typeof ORDER_VIEW_INCLUDE;
}>;

@Injectable()
export class OrdersRepository {
  constructor(private readonly prisma: PrismaService) {}

  findByChannelRef(channel: Channel, channelRef: string) {
    return this.prisma.order.findUnique({
      where: { channel_channelRef: { channel, channelRef } },
      select: { id: true, status: true, requestHash: true },
    });
  }

  /** Variations sold on this channel, by the ids the channel uses for them */
  findVariations(channel: Channel, variationRefs: string[]) {
    return this.prisma.variation.findMany({
      where: { channelRef: { in: variationRefs }, listing: { channel } },
      include: {
        product: true,
        listing: { select: { channelCurrency: true } },
      },
    });
  }

  /** Order, its items and one PENDING eSIM per unit, each with its own key */
  async create(client: DatabaseClient, order: NewOrder): Promise<string> {
    const { items, ...fields } = order;
    const created = await client.order.create({
      data: {
        ...fields,
        items: {
          create: items.map((item) => ({
            ...item,
            esims: {
              create: Array.from(
                { length: item.quantity },
                (_unused, index) => ({
                  seq: index + 1,
                  status: 'PENDING' as const,
                  providerKey: randomUUID(),
                }),
              ),
            },
          })),
        },
      },
      select: { id: true },
    });
    return created.id;
  }

  /** A cancel request on a paid order: hold it (PROCESSING -> PENDING) until the channel decides */
  async hold(orderId: string): Promise<boolean> {
    const { count } = await this.prisma.order.updateMany({
      where: { id: orderId, status: 'PROCESSING' },
      data: { status: 'PENDING' },
    });
    return count === 1;
  }

  /** UNPAID -> PAID on the channel: start buying */
  async markPaid(orderId: string): Promise<boolean> {
    const { count } = await this.prisma.order.updateMany({
      where: { id: orderId, status: 'PENDING' },
      data: { status: 'PROCESSING' },
    });
    return count === 1;
  }

  /**
   * Cancelled before delivery: every eSIM not yet delivered is
   * void. One still being issued keeps its cost; its QR code is stored but
   * never delivered. Returns the eSIMs that were already being bought.
   */
  async cancel(
    client: DatabaseClient,
    orderId: string,
  ): Promise<{ buying: string[]; delivered: number }> {
    const esims = await client.esim.findMany({
      where: { orderItem: { orderId } },
      select: { id: true, status: true },
    });
    const open = esims.filter(
      (esim) => esim.status !== 'COMPLETE' && esim.status !== 'VOID',
    );
    await client.esim.updateMany({
      where: {
        id: { in: open.map((esim) => esim.id) },
        status: { notIn: ['COMPLETE', 'VOID'] },
      },
      data: { status: 'VOID' },
    });
    const delivered = esims.filter((esim) => esim.status === 'COMPLETE').length;
    if (delivered === 0) {
      await client.order.update({
        where: { id: orderId },
        data: { status: 'VOID', failureReason: null },
      });
    }
    return {
      buying: open
        .filter((esim) => esim.status === 'BUYING' || esim.status === 'READY')
        .map((esim) => esim.id),
      delivered,
    };
  }

  findView(orderId: string): Promise<OrderView | null> {
    return this.prisma.order.findUnique({
      where: { id: orderId },
      include: ORDER_VIEW_INCLUDE,
    });
  }
}
