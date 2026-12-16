import {
  ConflictException,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import { BackgroundTasks } from '../../common/background/background-tasks.js';
import { addToContext } from '../../common/context/request-context.js';
import { AppLogger } from '../../common/logger/app-logger.service.js';
import { toDecimal } from '../../common/money/money.js';
import type { OrderStatus } from '../../generated/prisma/client.js';
import { TransactionRunner } from '../../prisma/transaction-runner.js';
import type { CommonOrder } from '../channels/interfaces/channel-adapter.interface.js';
import { EsimDeliveryService } from '../esim/esim-delivery.service.js';
import { EsimPurchaseService } from '../esim/esim-purchase.service.js';
import { PricingService } from '../pricing/pricing.service.js';
import { OrdersRepository } from './orders.repository.js';
import { type IntakeResult } from './interfaces/intake-result.interface.js';

const STATUS_BY_STATE: Record<CommonOrder['state'], OrderStatus> = {
  UNPAID: 'PENDING',
  PAID: 'PROCESSING',
  // Held like an unpaid order: nothing bought or delivered until the channel decides
  CANCEL_REQUEST: 'PENDING',
  CANCELLED: 'VOID',
};

/**
 * Every order from every channel goes through here: a push, a
 * missed event found by the poll and a website checkout all call `receive`.
 * The (channel, channelRef) unique key makes repeats harmless.
 */
@Injectable()
export class OrderIntakeService {
  constructor(
    private readonly orders: OrdersRepository,
    private readonly pricing: PricingService,
    private readonly transactions: TransactionRunner,
    private readonly purchase: EsimPurchaseService,
    private readonly delivery: EsimDeliveryService,
    private readonly background: BackgroundTasks,
    private readonly logger: AppLogger,
  ) {}

  /**
   * Stores the order (or moves a stored one on) and returns once it is in
   * the database. Buying starts in the background, after the caller replies.
   * `requestHash` is the website's: the same requestId with other content is 409.
   */
  async receive(
    order: CommonOrder,
    requestHash: string | null = null,
  ): Promise<IntakeResult> {
    const result = await this.store(order, requestHash);
    if (result.orderId) addToContext({ orderId: result.orderId });
    if (result.orderId && result.status === 'PROCESSING') {
      const orderId = result.orderId;
      this.background.run('PROVIDER_CREATE', () =>
        this.purchase.buyOrder(orderId),
      );
    }
    return result;
  }

  private async store(
    order: CommonOrder,
    requestHash: string | null,
  ): Promise<IntakeResult> {
    const existing = await this.orders.findByChannelRef(
      order.channel,
      order.channelRef,
    );
    if (!existing) {
      if (order.state === 'CANCELLED') {
        // Never stored and nothing bought: nothing to do
        return { orderId: null, status: null, created: false };
      }
      return this.create(order, requestHash);
    }
    addToContext({ orderId: existing.id });
    if (requestHash !== null && existing.requestHash !== requestHash) {
      throw new ConflictException(
        'This requestId was already used for a different order',
      );
    }
    if (order.state === 'PAID' && existing.status === 'PENDING') {
      await this.orders.markPaid(existing.id);
      return { orderId: existing.id, status: 'PROCESSING', created: false };
    }
    if (order.state === 'CANCELLED' && existing.status !== 'VOID') {
      return this.cancel(existing.id);
    }
    if (
      order.state === 'CANCEL_REQUEST' &&
      (await this.orders.hold(existing.id))
    ) {
      return { orderId: existing.id, status: 'PENDING', created: false };
    }
    return { orderId: existing.id, status: existing.status, created: false };
  }

  private async create(
    order: CommonOrder,
    requestHash: string | null,
  ): Promise<IntakeResult> {
    const refs = [...new Set(order.items.map((item) => item.variationRef))];
    const variations = await this.orders.findVariations(order.channel, refs);
    const byRef = new Map(
      variations.map((variation) => [variation.channelRef, variation]),
    );
    const unknown = refs.filter((ref) => !byRef.has(ref));
    if (unknown.length > 0) {
      throw new UnprocessableEntityException(
        `Unknown ${order.channel} variations: ${unknown.join(', ')}`,
      );
    }
    const providerCurrencies = new Set(
      variations.map((variation) => variation.product.providerCurrency),
    );
    if (providerCurrencies.size !== 1) {
      throw new UnprocessableEntityException(
        'One order must be bought in one provider currency',
      );
    }
    const [providerCurrency] = providerCurrencies;
    const exchangeRate = await this.pricing.findRate(
      providerCurrency,
      order.channelCurrency,
    );
    const status = STATUS_BY_STATE[order.state];

    try {
      const orderId = await this.transactions.run((transaction) =>
        this.orders.create(transaction, {
          channel: order.channel,
          channelRef: order.channelRef,
          requestHash,
          status,
          email: order.email ?? null,
          channelCurrency: order.channelCurrency,
          buyerTotal: order.buyerTotal,
          providerCurrency,
          exchangeRate: toDecimal(exchangeRate).toFixed(),
          orderTime: order.orderTime,
          items: order.items.map((item) => {
            const variation = byRef.get(item.variationRef);
            return {
              channelRef: item.channelRef,
              variationId: variation!.id,
              quantity: item.quantity,
              buyerPrice: item.buyerPrice,
              providerCost: variation!.product.providerCost,
            };
          }),
        }),
      );
      return { orderId, status, created: true };
    } catch (error) {
      // Two copies of the same push at once: the other one created it
      if ((error as { code?: string }).code === 'P2002')
        return this.store(order, requestHash);
      throw error;
    }
  }

  private async cancel(orderId: string): Promise<IntakeResult> {
    const outcome = await this.transactions.run((transaction) =>
      this.orders.cancel(transaction, orderId),
    );
    if (outcome.buying.length > 0) {
      this.logger.pino.warn(
        { stage: 'CANCEL', esimIds: outcome.buying },
        'order cancelled while eSIMs were being issued: not delivered, cost kept; ask the provider for a credit',
      );
    }
    if (outcome.delivered > 0) await this.delivery.afterChange(orderId);
    const view = await this.orders.findView(orderId);
    return { orderId, status: view?.status ?? 'VOID', created: false };
  }
}
