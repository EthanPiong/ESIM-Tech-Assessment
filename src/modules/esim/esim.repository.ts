import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  Channel,
  EsimStatus,
  OrderStatus,
  Prisma,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { DatabaseClient } from '../../prisma/transaction-runner.js';
import { SHIPPABLE_STATUSES, summarizeOrder } from './helpers/order-status.js';
import {
  LOW_BALANCE_FAILURE,
  RETRYABLE_FAILURES,
  TIMEOUT_FAILURE,
} from './constants/esim-failures.js';

export const PURCHASE_INCLUDE = {
  orderItem: {
    include: { variation: { include: { product: true } }, order: true },
  },
} as const;

export type EsimForPurchase = Prisma.EsimGetPayload<{
  include: typeof PURCHASE_INCLUDE;
}>;

/** 'This eSIM has no active refund': refunded eSIMs are never bought or delivered */
const NO_ACTIVE_REFUND = `NOT EXISTS (SELECT 1 FROM refund_item ri WHERE ri.esim_id = esim.id AND ri.active)`;

/**
 * Order statuses in which nothing is bought or delivered: PENDING is
 * unpaid or a cancel request is open (Shopee IN_CANCEL), VOID is cancelled.
 */
const HELD_ORDER_STATUSES: OrderStatus[] = ['PENDING', 'VOID'];
const ORDER_NOT_HELD = `EXISTS (SELECT 1 FROM order_item oi JOIN "order" o ON o.id = oi.order_id
  WHERE oi.id = esim.order_item_id AND o.status NOT IN ('PENDING', 'VOID'))`;
const ORDER_NOT_HELD_FILTER = {
  orderItem: { order: { status: { notIn: HELD_ORDER_STATUSES } } },
};

/**
 * Every eSIM state change is a conditional UPDATE: only a row still in the
 * expected state moves, so two processes, a retry and a duplicate webhook
 * cannot both win (doc/02 section 7).
 */
@Injectable()
export class EsimRepository {
  constructor(private readonly prisma: PrismaService) {}

  findForPurchase(esimId: string): Promise<EsimForPurchase | null> {
    return this.prisma.esim.findUnique({
      where: { id: esimId },
      include: PURCHASE_INCLUDE,
    });
  }

  findByOrder(orderId: string, status?: EsimStatus) {
    return this.prisma.esim.findMany({
      where: { orderItem: { orderId }, ...(status ? { status } : {}) },
      orderBy: [{ orderItem: { channelRef: 'asc' } }, { seq: 'asc' }],
    });
  }

  /** PENDING -> BUYING, only without an active refund and for a paid order (doc/02 Esim) */
  async claimForPurchase(esimId: string): Promise<boolean> {
    const count = await this.prisma.$executeRawUnsafe(
      `UPDATE esim SET status = 'BUYING', update_time = now()
       WHERE id = $1::uuid AND status = 'PENDING' AND ${NO_ACTIVE_REFUND} AND ${ORDER_NOT_HELD}`,
      esimId,
    );
    return count === 1;
  }

  async saveProviderRef(esimId: string, providerRef: string): Promise<void> {
    await this.prisma.esim.updateMany({
      where: { id: esimId, providerRef: null },
      data: { providerRef },
    });
  }

  /** BUYING -> FAILURE with the provider's code */
  async markFailed(
    esimId: string,
    failureReason: string,
    from: EsimStatus = 'BUYING',
  ): Promise<boolean> {
    const { count } = await this.prisma.esim.updateMany({
      where: { id: esimId, status: from },
      data: { status: 'FAILURE', failureReason },
    });
    return count === 1;
  }

  /**
   * Stores the QR code once. BUYING becomes READY; a VOID eSIM (refunded
   * while the provider was issuing) keeps its state: the code is kept for the
   * record and its cost, but never delivered (R4).
   * Returns the eSIM id when something changed, null for a repeat or an unknown key.
   */
  async saveIssued(
    providerKey: string,
    providerRef: string,
    qrCode: string,
    client: DatabaseClient = this.prisma,
  ): Promise<{ id: string; status: EsimStatus } | null> {
    const rows = await client.$queryRawUnsafe<
      { id: string; status: EsimStatus }[]
    >(
      `UPDATE esim SET qr_code = $2, provider_ref = $3, failure_reason = NULL, update_time = now(),
         status = CASE WHEN status IN ('BUYING', 'FAILURE') THEN 'READY'::esim_status ELSE status END
       WHERE provider_key = $1 AND qr_code IS NULL
       RETURNING id, status`,
      providerKey,
      qrCode,
      providerRef,
    );
    return rows[0] ?? null;
  }

  async markIssueFailed(
    providerKey: string,
    code: string,
  ): Promise<string | null> {
    const esim = await this.prisma.esim.findUnique({
      where: { providerKey },
      select: { id: true },
    });
    if (!esim) return null;
    await this.markFailed(esim.id, code);
    return esim.id;
  }

  /** READY -> COMPLETE once: duplicate webhooks deliver only once (O9) */
  async claimForDelivery(esimId: string): Promise<boolean> {
    const count = await this.prisma.$executeRawUnsafe(
      `UPDATE esim SET status = 'COMPLETE', update_time = now()
       WHERE id = $1::uuid AND status = 'READY' AND ${NO_ACTIVE_REFUND} AND ${ORDER_NOT_HELD}`,
      esimId,
    );
    return count === 1;
  }

  /** Delivery failed after the claim: back to READY so the sync job tries again */
  async releaseDelivery(esimId: string): Promise<void> {
    await this.prisma.esim.updateMany({
      where: { id: esimId, status: 'COMPLETE' },
      data: { status: 'READY' },
    });
  }

  /** FAILURE -> PENDING with a fresh key, only without an active refund */
  async resetForRetry(esimId: string): Promise<boolean> {
    const count = await this.prisma.$executeRawUnsafe(
      `UPDATE esim SET status = 'PENDING', provider_key = $2, provider_ref = NULL,
         failure_reason = NULL, update_time = now()
       WHERE id = $1::uuid AND status = 'FAILURE' AND ${NO_ACTIVE_REFUND}`,
      esimId,
      randomUUID(),
    );
    return count === 1;
  }

  /** Still waiting: touch updateTime so the next query waits another interval */
  async touch(esimId: string): Promise<void> {
    await this.prisma.esim.updateMany({
      where: { id: esimId },
      data: { updateTime: new Date() },
    });
  }

  /**
   * Paused while any eSIM failed for low balance; nothing else is stored.
   * One with an active refund is not waiting, so it never keeps the pause on
   * (release skips it too, so it would block every purchase until the refund ends).
   */
  async isPurchasePaused(): Promise<boolean> {
    const paused = await this.prisma.esim.findFirst({
      where: {
        status: 'FAILURE',
        failureReason: LOW_BALANCE_FAILURE,
        refundItems: { none: { active: true } },
      },
      select: { id: true },
    });
    return paused !== null;
  }

  /** Low-balance eSIMs back to PENDING with new keys, so they queue in order time */
  async releaseLowBalance(): Promise<number> {
    const ids = await this.prisma.esim.findMany({
      where: { status: 'FAILURE', failureReason: LOW_BALANCE_FAILURE },
      select: { id: true },
    });
    let released = 0;
    for (const { id } of ids) if (await this.resetForRetry(id)) released++;
    return released;
  }

  /** Waiting eSIMs without an active refund, oldest order first, with their cost */
  findWaiting(limit: number) {
    return this.prisma.esim.findMany({
      where: {
        status: 'PENDING',
        refundItems: { none: { active: true } },
        ...ORDER_NOT_HELD_FILTER,
      },
      include: {
        orderItem: {
          select: {
            providerCost: true,
            order: { select: { orderTime: true } },
          },
        },
      },
      orderBy: [{ orderItem: { order: { orderTime: 'asc' } } }, { seq: 'asc' }],
      take: limit,
    });
  }

  /** The sync job's queries (doc/02 section 8), all on the (status, updateTime) index */
  findStale(
    status: EsimStatus,
    olderThan: Date,
    limit: number,
    failureReasons?: string[],
  ) {
    return this.prisma.esim.findMany({
      where: {
        status,
        updateTime: { lt: olderThan },
        refundItems: { none: { active: true } },
        // BUYING is checked for every order, so the QR code and cost of an
        // eSIM bought before a hold or cancel are still recorded
        ...(status === 'BUYING' ? {} : ORDER_NOT_HELD_FILTER),
        ...(failureReasons ? { failureReason: { in: failureReasons } } : {}),
      },
      include: {
        orderItem: {
          select: { orderId: true, order: { select: { orderTime: true } } },
        },
      },
      orderBy: { updateTime: 'asc' },
      take: limit,
    });
  }

  /**
   * Voided (cancelled or refunded) while being bought: the provider has the
   * order, so it may still issue and charge. Checked until the wait limit.
   */
  findVoidedAwaitingIssue(olderThan: Date, orderedAfter: Date, limit: number) {
    return this.prisma.esim.findMany({
      where: {
        status: 'VOID',
        providerRef: { not: null },
        qrCode: null,
        updateTime: { lt: olderThan },
        orderItem: { order: { orderTime: { gte: orderedAfter } } },
      },
      select: { id: true, orderItem: { select: { orderId: true } } },
      orderBy: { updateTime: 'asc' },
      take: limit,
    });
  }

  /** Waited past the limit since the order came in: stop and hand to a person */
  async markTimedOut(orderedBefore: Date): Promise<string[]> {
    const rows = await this.prisma.$queryRawUnsafe<{ id: string }[]>(
      `UPDATE esim SET status = 'FAILURE', failure_reason = '${TIMEOUT_FAILURE}', update_time = now()
       FROM order_item oi JOIN "order" o ON o.id = oi.order_id
       WHERE esim.order_item_id = oi.id AND o.order_time < $1 AND o.status <> 'PENDING'
         AND (esim.status IN ('PENDING', 'BUYING')
              OR (esim.status = 'FAILURE' AND esim.failure_reason = ANY($2::text[])))
       RETURNING esim.id`,
      orderedBefore,
      RETRYABLE_FAILURES,
    );
    return rows.map((row) => row.id);
  }

  /** The order and channel ids delivery needs */
  findDelivery(esimId: string) {
    return this.prisma.esim.findUnique({
      where: { id: esimId },
      select: {
        id: true,
        qrCode: true,
        orderItem: {
          select: {
            channelRef: true,
            order: {
              select: {
                id: true,
                channel: true,
                channelRef: true,
                email: true,
              },
            },
          },
        },
      },
    });
  }

  /**
   * Re-sums the order status from its eSIMs (order-status.ts). An unpaid
   * (PENDING) or cancelled (VOID) order keeps its status.
   */
  async refreshOrderStatus(
    orderId: string,
  ): Promise<{ before: OrderStatus; after: OrderStatus }> {
    const order = await this.prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      select: {
        status: true,
        items: {
          select: {
            esims: { select: { status: true, failureReason: true } },
          },
        },
      },
    });
    if (order.status === 'PENDING' || order.status === 'VOID') {
      return { before: order.status, after: order.status };
    }
    const summary = summarizeOrder(order.items.flatMap((item) => item.esims));
    await this.prisma.order.updateMany({
      where: { id: orderId, status: { not: 'VOID' } },
      data: { status: summary.status, failureReason: summary.failureReason },
    });
    return { before: order.status, after: summary.status };
  }

  findOrderChannel(orderId: string) {
    return this.prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      select: {
        channel: true,
        channelRef: true,
        status: true,
        channelShipTime: true,
      },
    });
  }

  async saveChannelShip(orderId: string): Promise<void> {
    await this.prisma.order.update({
      where: { id: orderId },
      data: { channelShipTime: new Date() },
    });
  }

  /** Done orders on these channels that are not shipped on the channel yet */
  findUnshippedOrders(channels: Channel[], limit: number) {
    return this.prisma.order.findMany({
      where: {
        channel: { in: channels },
        status: { in: [...SHIPPABLE_STATUSES] },
        channelShipTime: null,
      },
      select: { id: true },
      orderBy: { orderTime: 'asc' },
      take: limit,
    });
  }

  findByKey(providerKey: string) {
    return this.prisma.esim.findUnique({
      where: { providerKey },
      select: {
        id: true,
        status: true,
        orderItem: { select: { orderId: true } },
      },
    });
  }

  /** Everything waiting to be bought: PENDING plus low-balance failures, no active refund */
  findWaitingWithLowBalance() {
    return this.prisma.esim.findMany({
      where: {
        refundItems: { none: { active: true } },
        ...ORDER_NOT_HELD_FILTER,
        OR: [
          { status: 'PENDING' },
          { status: 'FAILURE', failureReason: LOW_BALANCE_FAILURE },
        ],
      },
      select: { id: true, orderItem: { select: { providerCost: true } } },
    });
  }
}
