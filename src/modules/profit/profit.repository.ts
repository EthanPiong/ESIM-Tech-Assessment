import { Injectable } from '@nestjs/common';
import type { Channel, Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';

export const PROFIT_INCLUDE = {
  items: {
    include: {
      variation: { select: { product: { select: { destination: true } } } },
      esims: {
        orderBy: { seq: 'asc' },
        select: {
          id: true,
          seq: true,
          qrCode: true,
          refundItems: {
            where: { active: true, refund: { status: 'ACCEPT' } },
            select: { buyerRefund: true, providerRefund: true },
          },
        },
      },
    },
  },
} as const satisfies Prisma.OrderInclude;

export type OrderForProfit = Prisma.OrderGetPayload<{
  include: typeof PROFIT_INCLUDE;
}>;

@Injectable()
export class ProfitRepository {
  constructor(private readonly prisma: PrismaService) {}

  findOrder(orderId: string): Promise<OrderForProfit | null> {
    return this.prisma.order.findUnique({
      where: { id: orderId },
      include: PROFIT_INCLUDE,
    });
  }

  findOrders(from?: Date, to?: Date): Promise<OrderForProfit[]> {
    return this.prisma.order.findMany({
      where: {
        orderTime: {
          ...(from ? { gte: from } : {}),
          ...(to ? { lt: to } : {}),
        },
      },
      include: PROFIT_INCLUDE,
      orderBy: { orderTime: 'asc' },
    });
  }

  /** Paid orders not settled yet, on the given channels */
  findUnsettled(channels: Channel[], limit: number) {
    return this.prisma.order.findMany({
      where: {
        channel: { in: channels },
        channelPayout: null,
        status: { not: 'PENDING' },
      },
      select: { id: true, channel: true, channelRef: true, orderTime: true },
      orderBy: { orderTime: 'asc' },
      take: limit,
    });
  }

  async savePayout(orderId: string, channelPayout: string): Promise<void> {
    await this.prisma.order.update({
      where: { id: orderId },
      data: { channelPayout },
    });
  }
}
