import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { addToContext } from '../../common/context/request-context.js';
import { allocate } from '../../common/money/allocate.js';
import { toDecimal } from '../../common/money/money.js';
import type { Channel } from '../../generated/prisma/client.js';
import { TransactionRunner } from '../../prisma/transaction-runner.js';
import type { CommonRefund } from '../channels/interfaces/channel-adapter.interface.js';
import { EsimDeliveryService } from '../esim/esim-delivery.service.js';
import { EsimPurchaseService } from '../esim/esim-purchase.service.js';
import { RefundsRepository } from './refunds.repository.js';
import { OrderNotFoundError } from './exceptions/order-not-found.exception.js';

/**
 * One refund flow for every channel. Adapters turn platform data
 * into CommonRefund; from here on nothing depends on the channel.
 * - PENDING: the refunded eSIMs are neither bought nor delivered.
 * - ACCEPT: they become VOID.
 * - REJECT: their refund items stop counting; buying and delivery resume.
 */
@Injectable()
export class RefundsService {
  constructor(
    private readonly refunds: RefundsRepository,
    private readonly transactions: TransactionRunner,
    private readonly purchase: EsimPurchaseService,
    private readonly delivery: EsimDeliveryService,
  ) {}

  async record(
    channel: Channel,
    refund: CommonRefund,
  ): Promise<{ refundId: string }> {
    const order = await this.refunds.findOrder(channel, refund.orderRef);
    if (!order) {
      // Not stored yet: the push is answered with an error and comes again
      throw new OrderNotFoundError(
        `Order ${refund.orderRef} not found on ${channel}`,
      );
    }
    addToContext({ orderId: order.id });

    const outcome = await this.transactions.run(async (transaction) => {
      let stored = await this.refunds.findRefund(
        transaction,
        order.id,
        refund.channelRef,
      );
      if (!stored) {
        const created = await this.refunds.createRefund(
          transaction,
          order.id,
          refund.channelRef,
          'PENDING',
        );
        await this.refunds.addItems(
          transaction,
          created.id,
          await this.pickItems(transaction, order, refund),
        );
        stored = await this.refunds.findRefund(
          transaction,
          order.id,
          refund.channelRef,
        );
      }
      const refundId = (stored as { id: string }).id;
      if (refund.state === 'PENDING')
        return { refundId, changed: [] as string[], state: refund.state };
      if (
        !(await this.refunds.moveStatus(transaction, refundId, refund.state))
      ) {
        return { refundId, changed: [], state: refund.state };
      }
      if (refund.state === 'ACCEPT') {
        const esimIds = (
          await this.refunds.activeItems(transaction, refundId)
        ).map((item) => item.esimId);
        await this.refunds.voidEsims(transaction, esimIds);
        await this.refunds.clearChannelPayout(transaction, order.id);
        return { refundId, changed: esimIds, state: refund.state };
      }
      return {
        refundId,
        changed: await this.refunds.deactivateItems(transaction, refundId),
        state: refund.state,
      };
    });

    if (outcome.state === 'REJECT') await this.resume(outcome.changed);
    await this.delivery.afterChange(order.id);
    return { refundId: outcome.refundId };
  }

  /**
   * The provider decides what it credits back: anything from 0 to what it
   * charged (brief, provider-api.md section 6). It never charged for an eSIM
   * that was not issued, so only 0 fits there.
   */
  async setProviderRefund(
    refundItemId: string,
    providerRefund: string,
  ): Promise<void> {
    const limit = await this.refunds.findCreditLimit(refundItemId);
    if (!limit) {
      throw new NotFoundException(`Refund item ${refundItemId} not found`);
    }
    const credit = toDecimal(providerRefund);
    const { orderItem, qrCode } = limit.esim;
    const currency = orderItem.order.providerCurrency;
    if (qrCode === null && !credit.isZero()) {
      throw new BadRequestException(
        'The provider never charged for this eSIM (it was not issued), so it can only credit back 0',
      );
    }
    if (credit.greaterThan(orderItem.providerCost)) {
      throw new BadRequestException(
        `The provider can credit back at most what it charged: ${orderItem.providerCost.toFixed()} ${currency}, not ${providerRefund}`,
      );
    }
    await this.refunds.setProviderRefund(refundItemId, providerRefund);
  }

  /** Refunds that wait for an admin to enter what the provider credited back */
  async listAwaitingProviderRefund() {
    const items = await this.refunds.findAwaitingProviderRefund();
    return items.map((item) => ({
      refundItemId: item.id,
      esimId: item.esimId,
      buyerRefund: item.buyerRefund.toFixed(),
      // The provider credits back between 0 and this
      providerCost: item.esim.orderItem.providerCost.toFixed(),
      providerCurrency: item.refund.order.providerCurrency,
      refundRef: item.refund.channelRef,
      orderId: item.refund.order.id,
      channel: item.refund.order.channel,
      orderRef: item.refund.order.channelRef,
    }));
  }

  /**
   * Chooses the eSIMs: the ones named, else undelivered ones first; splits
   * each line's amount over its eSIMs so the parts add up exactly (R8).
   */
  private async pickItems(
    transaction: Parameters<Parameters<TransactionRunner['run']>[0]>[0],
    order: { id: string; channelCurrency: string },
    refund: CommonRefund,
  ): Promise<{ esimId: string; buyerRefund: string }[]> {
    const items: { esimId: string; buyerRefund: string }[] = [];
    for (const line of refund.lines) {
      const candidates = line.esimIds
        ? await this.refunds.findEsimsOfOrder(
            transaction,
            order.id,
            line.esimIds,
          )
        : await this.refunds.refundableEsims(
            transaction,
            order.id,
            line.orderItemRef,
          );
      const chosen = candidates.slice(0, line.esimIds?.length ?? line.units);
      if (chosen.length < (line.esimIds?.length ?? line.units)) {
        throw new BadRequestException(
          `Refund ${refund.channelRef} asks for ${line.units} eSIMs of ${line.orderItemRef}; only ${chosen.length} can be refunded`,
        );
      }
      const amounts = allocate(
        line.buyerRefund,
        chosen.map(() => '1'),
        order.channelCurrency,
      );
      chosen.forEach((esim, index) => {
        if (
          amounts[index].isNegative() ||
          amounts[index].greaterThan(esim.orderItem.buyerPrice)
        ) {
          throw new BadRequestException(
            `Refund of ${amounts[index].toFixed()} for one eSIM is outside 0 to its price ${toDecimal(esim.orderItem.buyerPrice).toFixed()}`,
          );
        }
        items.push({ esimId: esim.id, buyerRefund: amounts[index].toFixed() });
      });
    }
    return items;
  }

  /** After a rejected refund: deliver what was issued, buy what was waiting (R10) */
  private async resume(esimIds: string[]): Promise<void> {
    for (const esim of await this.refunds.esimStates(esimIds)) {
      if (esim.status === 'READY') await this.delivery.deliver(esim.id);
      if (esim.status === 'PENDING') await this.purchase.buy(esim.id);
    }
  }
}
