import request from 'supertest';
import type { Channel } from '../../src/generated/prisma/client.js';
import { PricingService } from '../../src/modules/pricing/pricing.service.js';
import type { TestApp } from './test-app.js';

export interface SoldVariation {
  variationRef: string;
  listingRef: string;
  productCode: string;
  /** Our price for it on that channel: what the channel's buyer pays */
  buyerPrice: string;
}

/** The first `count` variations a channel sells, with the ids the channel uses */
export async function soldVariations(
  test: TestApp,
  channel: Channel,
  count: number,
): Promise<SoldVariation[]> {
  const variations = await test.prisma.variation.findMany({
    where: { listing: { channel } },
    include: { listing: true, product: true },
    orderBy: { product: { code: 'asc' } },
    take: count,
  });
  const pricing = await test.app.get(PricingService).loadChannelPricing(
    channel,
    variations.map((variation) => variation.product.providerCurrency),
  );
  return variations.map((variation) => ({
    variationRef: variation.channelRef!,
    listingRef: variation.listing.channelRef!,
    productCode: variation.product.code,
    buyerPrice: pricing
      .buyerPrice(variation.product, variation.manualBuyerPrice)
      .toFixed(2),
  }));
}

export async function newRequestId(test: TestApp): Promise<string> {
  const response = await request(test.app.getHttpServer())
    .post('/api/request-id')
    .expect(201);
  return response.body.requestId as string;
}

export function postWebsiteOrder(
  test: TestApp,
  body: {
    requestId: string;
    email?: string;
    items: { variationRef: string; quantity: number }[];
  },
) {
  return request(test.app.getHttpServer())
    .post('/orders')
    .send({ email: 'buyer@example.com', ...body });
}

export function postPush(
  test: TestApp,
  channel: 'shopee' | 'lazada',
  signed: { body: string; authorization: string },
) {
  return request(test.app.getHttpServer())
    .post(`/webhooks/channels/${channel}`)
    .set('content-type', 'application/json')
    .set('authorization', signed.authorization)
    .send(signed.body);
}

export function postProviderEvent(
  test: TestApp,
  body: Record<string, unknown>,
) {
  return request(test.app.getHttpServer())
    .post('/webhooks/provider')
    .send(body);
}

/** Adds a Shopee order to the fake platform; lines are [variation, quantity] */
export function addShopeeOrder(
  test: TestApp,
  orderSn: string,
  status: string,
  lines: [SoldVariation, number][],
): void {
  test.shopee.orders.set(orderSn, {
    order_sn: orderSn,
    order_status: status,
    currency: 'MYR',
    total_amount: lines.reduce(
      (sum, [variation, quantity]) =>
        sum + Number(variation.buyerPrice) * quantity,
      0,
    ),
    create_time: Math.floor(Date.now() / 1000),
    item_list: lines.map(([variation, quantity]) => ({
      item_id: Number(variation.listingRef),
      model_id: Number(variation.variationRef),
      model_quantity_purchased: quantity,
      model_discounted_price: Number(variation.buyerPrice),
    })),
  });
}

export function addLazadaOrder(
  test: TestApp,
  orderId: number,
  status: string,
  variations: SoldVariation[],
  updatedAt = new Date(),
): void {
  test.lazada.orders.set(String(orderId), {
    order: {
      order_id: orderId,
      statuses: [status],
      created_at: updatedAt.toISOString(),
      updated_at: updatedAt.toISOString(),
    },
    items: variations.map((variation, index) => ({
      order_item_id: orderId * 10 + index,
      sku_id: variation.variationRef,
      paid_price: variation.buyerPrice,
      currency: 'MYR',
      status,
    })),
  });
}

export function shopeeOrderPush(
  test: TestApp,
  orderSn: string,
  status: string,
) {
  return test.shopee.signedPush({
    shop_id: 200001,
    code: 3,
    timestamp: 0,
    data: { ordersn: orderSn, status },
  });
}

export async function esimsOfOrder(test: TestApp, orderId: string) {
  return test.prisma.esim.findMany({
    where: { orderItem: { orderId } },
    orderBy: [{ orderItem: { channelRef: 'asc' } }, { seq: 'asc' }],
  });
}

export async function findOrder(
  test: TestApp,
  channel: Channel,
  channelRef: string,
) {
  return test.prisma.order.findUnique({
    where: { channel_channelRef: { channel, channelRef } },
  });
}

/** A moment after every sync wait has passed, for one sweep round */
export function later(minutes: number): Date {
  return new Date(Date.now() + minutes * 60_000);
}
