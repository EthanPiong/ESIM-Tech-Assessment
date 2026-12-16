import { Injectable } from '@nestjs/common';
import {
  type Channel,
  type EsimStatus,
  type RefundStatus,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { DatabaseClient } from '../../prisma/transaction-runner.js';

/** Refund the eSIMs the buyer is least likely to have used first */
const AWAITING_LIST_LIMIT = 100;

const REFUND_ORDER: EsimStatus[] = [
  'PENDING',
  'FAILURE',
  'BUYING',
  'READY',
  'COMPLETE',
];

@Injectable()
export class RefundsRepository {
  constructor(private readonly prisma: PrismaService) {}

  findOrder(channel: Channel, channelRef: string) {
    return this.prisma.order.findUnique({
      where: { channel_channelRef: { channel, channelRef } },
      select: { id: true, channelCurrency: true },
    });
  }

  findRefund(client: DatabaseClient, orderId: string, channelRef: string) {
    return client.refund.findUnique({
      where: { orderId_channelRef: { orderId, channelRef } },
      include: { items: true },
    });
  }

  createRefund(
    client: DatabaseClient,
    orderId: string,
    channelRef: string,
    status: RefundStatus,
  ) {
    return client.refund.create({
      data: { orderId, channelRef, status },
      select: { id: true },
    });
  }

  /** Only a pending refund moves on; an older push arriving late changes nothing */
  async moveStatus(
    client: DatabaseClient,
    refundId: string,
    status: RefundStatus,
  ): Promise<boolean> {
    const { count } = await client.refund.updateMany({
      where: { id: refundId, status: 'PENDING' },
      data: { status },
    });
    return count === 1;
  }

  /** eSIMs of one order line that have no active refund, best candidates first */
  async refundableEsims(
    client: DatabaseClient,
    orderId: string,
    orderItemRef: string,
  ) {
    const esims = await client.esim.findMany({
      where: {
        orderItem: { orderId, channelRef: orderItemRef },
        status: { not: 'VOID' },
        refundItems: { none: { active: true } },
      },
      select: {
        id: true,
        status: true,
        seq: true,
        orderItem: { select: { buyerPrice: true } },
      },
    });
    return esims.sort(
      (left, right) =>
        REFUND_ORDER.indexOf(left.status) -
          REFUND_ORDER.indexOf(right.status) || left.seq - right.seq,
    );
  }

  findEsimsOfOrder(client: DatabaseClient, orderId: string, esimIds: string[]) {
    return client.esim.findMany({
      where: {
        id: { in: esimIds },
        orderItem: { orderId },
        refundItems: { none: { active: true } },
      },
      select: {
        id: true,
        status: true,
        seq: true,
        orderItem: { select: { buyerPrice: true } },
      },
    });
  }

  async addItems(
    client: DatabaseClient,
    refundId: string,
    items: { esimId: string; buyerRefund: string }[],
  ): Promise<void> {
    await client.refundItem.createMany({
      data: items.map((item) => ({
        refundId,
        esimId: item.esimId,
        buyerRefund: item.buyerRefund,
        active: true,
      })),
    });
  }

  activeItems(client: DatabaseClient, refundId: string) {
    return client.refundItem.findMany({
      where: { refundId, active: true },
      select: { esimId: true },
    });
  }

  /** ACCEPT: refunded eSIMs are void and never delivered or shown (requirement 4) */
  async voidEsims(client: DatabaseClient, esimIds: string[]): Promise<void> {
    await client.esim.updateMany({
      where: { id: { in: esimIds }, status: { not: 'VOID' } },
      data: { status: 'VOID' },
    });
  }

  /**
   * A payout read before this refund does not have it taken off: cleared,
   * so the next payout read stores the settlement with the refund in it.
   */
  async clearChannelPayout(
    client: DatabaseClient,
    orderId: string,
  ): Promise<void> {
    await client.order.update({
      where: { id: orderId },
      data: { channelPayout: null },
    });
  }

  /** REJECT: the items stop counting, so the eSIMs can be bought or delivered again */
  async deactivateItems(
    client: DatabaseClient,
    refundId: string,
  ): Promise<string[]> {
    const items = await this.activeItems(client, refundId);
    await client.refundItem.updateMany({
      where: { refundId },
      data: { active: false },
    });
    return items.map((item) => item.esimId);
  }

  esimStates(esimIds: string[]) {
    return this.prisma.esim.findMany({
      where: { id: { in: esimIds } },
      select: { id: true, status: true },
    });
  }

  /** What the provider charged for the refunded eSIM: the most it can credit back */
  findCreditLimit(refundItemId: string) {
    return this.prisma.refundItem.findUnique({
      where: { id: refundItemId },
      select: {
        esim: {
          select: {
            qrCode: true,
            orderItem: {
              select: {
                providerCost: true,
                order: { select: { providerCurrency: true } },
              },
            },
          },
        },
      },
    });
  }

  /** Admin keys in what the provider credited back, in the provider currency */
  async setProviderRefund(refundItemId: string, providerRefund: string) {
    const { count } = await this.prisma.refundItem.updateMany({
      where: { id: refundItemId },
      data: { providerRefund },
    });
    return count === 1;
  }

  /**
   * Accepted refunds of issued eSIMs with no provider refund entered: profit
   * stays "pending" (R9). Oldest first (ids are time-ordered uuid v7).
   */
  findAwaitingProviderRefund() {
    return this.prisma.refundItem.findMany({
      where: {
        active: true,
        providerRefund: null,
        refund: { status: 'ACCEPT' },
        esim: { qrCode: { not: null } },
      },
      orderBy: { id: 'asc' },
      // Oldest first: the next ones show once these are entered
      take: AWAITING_LIST_LIMIT,
      select: {
        id: true,
        esimId: true,
        buyerRefund: true,
        refund: {
          select: {
            channelRef: true,
            order: {
              select: {
                id: true,
                channel: true,
                channelRef: true,
                providerCurrency: true,
              },
            },
          },
        },
        esim: { select: { orderItem: { select: { providerCost: true } } } },
      },
    });
  }
}
