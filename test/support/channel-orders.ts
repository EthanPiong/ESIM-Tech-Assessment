import request from 'supertest';
import { roundToCurrency, type Decimal } from '../../src/common/money/money.js';
import type { Channel } from '../../src/generated/prisma/client.js';
import {
  addLazadaOrder,
  addShopeeOrder,
  esimsOfOrder,
  findOrder,
  newRequestId,
  postProviderEvent,
  postPush,
  postWebsiteOrder,
  shopeeOrderPush,
  soldVariations,
  type SoldVariation,
} from './order-helpers.js';
import type { TestApp } from './test-app.js';

export const ADMIN_KEY = 'test-admin-key-0000';
export const CHANNELS = ['WEBSITE', 'SHOPEE', 'LAZADA'] as const;

export interface PlacedOrder {
  channel: Channel;
  orderId: string;
  orderRef: string;
  /** Shopee item id / Lazada order item ids, to write platform refunds */
  firstItemRef: string;
  variation: SoldVariation;
}

/**
 * Orders and refunds sent the way each channel sends them: the website
 * calls our API, Shopee and Lazada push a signed message and we read the
 * details back from the fake platform.
 */
export class ChannelOrders {
  private readonly variations = {} as Record<Channel, SoldVariation>;
  private nextRef = 100;

  private constructor(private readonly test: TestApp) {}

  /** Uses the first variation each channel sells */
  static async create(test: TestApp): Promise<ChannelOrders> {
    const orders = new ChannelOrders(test);
    for (const channel of CHANNELS) {
      [orders.variations[channel]] = await soldVariations(test, channel, 1);
    }
    return orders;
  }

  /** An order of `units` eSIMs on the channel; `issue` also delivers them all */
  async placeOrder(
    channel: Channel,
    units: number,
    issue = true,
  ): Promise<PlacedOrder> {
    const variation = this.variations[channel];
    const ref = String(++this.nextRef);
    let orderRef = ref;
    if (channel === 'WEBSITE') {
      orderRef = await newRequestId(this.test);
      await postWebsiteOrder(this.test, {
        requestId: orderRef,
        items: [{ variationRef: variation.variationRef, quantity: units }],
      }).expect(201);
    } else if (channel === 'SHOPEE') {
      addShopeeOrder(this.test, ref, 'READY_TO_SHIP', [[variation, units]]);
      await postPush(
        this.test,
        'shopee',
        shopeeOrderPush(this.test, ref, 'READY_TO_SHIP'),
      ).expect(200);
    } else {
      addLazadaOrder(
        this.test,
        Number(ref),
        'pending',
        Array.from({ length: units }, () => variation),
      );
      await postPush(
        this.test,
        'lazada',
        this.test.lazada.signedPush({
          message_type: 0,
          data: { trade_order_id: ref },
        }),
      ).expect(200);
    }
    await this.test.settle();
    const order = await findOrder(this.test, channel, orderRef);
    if (issue) {
      for (const esim of await esimsOfOrder(this.test, order!.id)) {
        expect(
          (
            await postProviderEvent(
              this.test,
              this.test.provider.issue(esim.id),
            )
          ).body.code,
        ).toBe('0000');
      }
      await this.test.settle();
    }
    const firstItem = await this.test.prisma.orderItem.findFirstOrThrow({
      where: { orderId: order!.id },
      orderBy: { channelRef: 'asc' },
    });
    return {
      channel,
      orderId: order!.id,
      orderRef,
      firstItemRef: firstItem.channelRef,
      variation,
    };
  }

  /** The channel's own refund message for the first eSIM, sent the way that channel sends it */
  async refundFirstEsim(
    placed: PlacedOrder,
    buyerRefund: string,
    state: 'ACCEPT' | 'PENDING' | 'REJECT' = 'ACCEPT',
  ) {
    const refundRef = `R${++this.nextRef}`;
    if (placed.channel === 'WEBSITE') {
      const [esim] = await esimsOfOrder(this.test, placed.orderId);
      await request(this.test.app.getHttpServer())
        .post(`/orders/${placed.orderRef}/refunds`)
        .set('x-admin-key', ADMIN_KEY)
        .send({ refundRef, items: [{ esimId: esim.id, buyerRefund }] })
        .expect(201);
      return refundRef;
    }
    if (placed.channel === 'SHOPEE') {
      this.test.shopee.returns.set(refundRef, {
        return_sn: refundRef,
        order_sn: placed.orderRef,
        status: {
          ACCEPT: 'ACCEPTED',
          PENDING: 'REQUESTED',
          REJECT: 'CANCELLED',
        }[state],
        currency: 'MYR',
        refund_amount: Number(buyerRefund),
        item: [
          {
            item_id: Number(placed.variation.listingRef),
            model_id: Number(placed.variation.variationRef),
            amount: 1,
            item_price: Number(placed.variation.buyerPrice),
          },
        ],
      });
      await postPush(
        this.test,
        'shopee',
        this.test.shopee.signedPush({
          shop_id: 200001,
          code: 29,
          timestamp: 0,
          data: { return_sn: refundRef },
        }),
      ).expect(200);
      return refundRef;
    }
    this.test.lazada.reverses.set(refundRef.slice(1), {
      reverse_order_id: Number(refundRef.slice(1)),
      trade_order_id: Number(placed.orderRef),
      request_type: 'ONLY_REFUND',
      reverse_order_lines: [
        {
          trade_order_line_id: Number(placed.firstItemRef),
          // Lazada sends cents (R7)
          refund_amount: Math.round(Number(buyerRefund) * 100),
          reverse_status: {
            ACCEPT: 'REFUND_SUCCESS',
            PENDING: 'REQUEST_INITIATE',
            REJECT: 'REQUEST_REJECT',
          }[state],
          is_need_refund: true,
        },
      ],
    });
    await postPush(
      this.test,
      'lazada',
      this.test.lazada.signedPush({
        message_type: 10,
        data: { reverse_order_id: refundRef.slice(1) },
      }),
    ).expect(200);
    await this.test.settle();
    return refundRef;
  }
}

/** FULL / COST: all of it; HALF / HALF_COST: half, rounded to the currency */
export function refundAmount(
  whole: Decimal,
  share: 'FULL' | 'COST' | 'HALF' | 'HALF_COST',
  currency: string,
): string {
  return share === 'FULL' || share === 'COST'
    ? roundToCurrency(whole, currency).toFixed(2)
    : roundToCurrency(whole.times('0.5'), currency).toFixed(2);
}
