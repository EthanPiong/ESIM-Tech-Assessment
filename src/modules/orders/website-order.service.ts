import { createHash } from 'node:crypto';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { toDecimal } from '../../common/money/money.js';
import type { Env } from '../../config/env.schema.js';
import { WEBSITE_CHANNEL } from '../channels/website/website-channel.js';
import { PricingService } from '../pricing/pricing.service.js';
import type { WebsiteOrderRequest } from './dto/website-order.dto.js';
import { OrderIntakeService } from './order-intake.service.js';
import { toOrderResponse } from './helpers/order-response.js';
import { OrdersRepository } from './orders.repository.js';
import { hasValidRequestId, issueRequestId } from './helpers/request-id.js';
import { type IntakeResult } from './interfaces/intake-result.interface.js';

/** Website checkout. Payment is out of scope: an order placed is paid. */
@Injectable()
export class WebsiteOrderService {
  constructor(
    private readonly orders: OrdersRepository,
    private readonly intake: OrderIntakeService,
    private readonly pricing: PricingService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  newRequestId(): string {
    return issueRequestId(
      this.config.get('REQUEST_ID_SECRET', { infer: true }),
    );
  }

  /**
   * The requestId is the order's channelRef: clicking "pay" three times makes
   * one order (O3). The same requestId with other items or email is 409.
   */
  async place(request: WebsiteOrderRequest): Promise<IntakeResult> {
    if (
      !hasValidRequestId(
        request.requestId,
        this.config.get('REQUEST_ID_SECRET', { infer: true }),
      )
    ) {
      throw new BadRequestException('requestId is not one we issued');
    }
    const lines = mergeLines(request.items);
    const requestHash = createHash('sha256')
      .update(JSON.stringify({ email: request.email.toLowerCase(), lines }))
      .digest('hex');

    const variations = await this.orders.findVariations(
      WEBSITE_CHANNEL,
      lines.map((line) => line.variationRef),
    );
    if (variations.length !== lines.length) {
      throw new UnprocessableEntityException(
        'Some items are not sold on the website',
      );
    }
    const pricing = await this.pricing.loadChannelPricing(
      WEBSITE_CHANNEL,
      variations.map((variation) => variation.product.providerCurrency),
    );
    const byRef = new Map(
      variations.map((variation) => [variation.channelRef, variation]),
    );
    const items = lines.map((line) => {
      const variation = byRef.get(line.variationRef)!;
      const price = pricing.buyerPrice(
        variation.product,
        variation.manualBuyerPrice,
      );
      return {
        channelRef: line.variationRef,
        variationRef: line.variationRef,
        quantity: line.quantity,
        buyerPrice: price.toFixed(),
        total: price.times(line.quantity),
      };
    });

    return this.intake.receive(
      {
        channel: WEBSITE_CHANNEL,
        channelRef: request.requestId,
        state: 'PAID',
        channelCurrency: pricing.channelCurrency,
        buyerTotal: items
          .reduce((sum, item) => sum.plus(item.total), toDecimal('0'))
          .toFixed(),
        orderTime: new Date(),
        email: request.email,
        items: items.map(({ total: _total, ...item }) => item),
      },
      requestHash,
    );
  }

  /** Refunded eSIMs never show their QR code (requirement 4) */
  async view(orderId: string) {
    const order = await this.orders.findView(orderId);
    if (!order) throw new NotFoundException(`Order ${orderId} not found`);
    return toOrderResponse(order);
  }
}

/** The same variation twice is one line, so the hash does not depend on order */
function mergeLines(items: WebsiteOrderRequest['items']) {
  const quantities = new Map<string, number>();
  for (const item of items) {
    quantities.set(
      item.variationRef,
      (quantities.get(item.variationRef) ?? 0) + item.quantity,
    );
  }
  return [...quantities]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([variationRef, quantity]) => ({ variationRef, quantity }));
}
