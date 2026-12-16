import {
  Prisma,
  type PrismaClient,
} from '../../src/generated/prisma/client.js';
import { createTestPrisma, resetDatabase } from './test-prisma.js';

// Plan 4.7 D-1 to D-4: the database itself refuses duplicates and bad values,
// so dedupe still holds when two requests race past the application checks.

let prisma: PrismaClient;

beforeAll(() => {
  prisma = createTestPrisma();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
});

/** One full chain: product, listing, variation, order, item, eSIM, refund. */
async function seedChain() {
  const product = await prisma.product.create({
    data: {
      code: 'P-CN-1GB-5D',
      name: 'China 1GB/Day 5 Days',
      type: 'DAILY_PACK',
      destination: 'CN',
      dataGb: 1,
      days: 5,
      providerCost: '2.4000',
      providerCurrency: 'USD',
    },
  });
  const listing = await prisma.listing.create({
    data: { channel: 'SHOPEE', name: 'China Daily', channelCurrency: 'MYR' },
  });
  const variation = await prisma.variation.create({
    data: { listingId: listing.id, productId: product.id },
  });
  const order = await prisma.order.create({
    data: {
      channel: 'SHOPEE',
      channelRef: 'SN-1',
      status: 'PENDING',
      channelCurrency: 'MYR',
      buyerTotal: '43.2000',
      providerCurrency: 'USD',
      exchangeRate: '4.00000000',
      orderTime: new Date(),
    },
  });
  const item = await prisma.orderItem.create({
    data: {
      orderId: order.id,
      channelRef: 'item-1',
      variationId: variation.id,
      quantity: 3,
      buyerPrice: '14.4000',
      providerCost: '2.4000',
    },
  });
  const esim = await prisma.esim.create({
    data: {
      orderItemId: item.id,
      seq: 1,
      status: 'PENDING',
      providerKey: 'key-1',
    },
  });
  const refund = await prisma.refund.create({
    data: { orderId: order.id, channelRef: 'RT-1', status: 'PENDING' },
  });
  return { product, listing, variation, order, item, esim, refund };
}

async function expectUniqueViolation(write: Promise<unknown>): Promise<void> {
  const error = await write.then(
    () => null,
    (error: unknown) => error,
  );
  expect(error).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
  expect((error as Prisma.PrismaClientKnownRequestError).code).toBe('P2002');
}

async function expectCheckViolation(
  write: Promise<unknown>,
  constraint: string,
): Promise<void> {
  await expect(write).rejects.toThrow(new RegExp(constraint));
}

describe('D-1 unique constraints raise P2002', () => {
  it('ExchangeRate (fromCurrency, toCurrency)', async () => {
    const data = { fromCurrency: 'USD', toCurrency: 'MYR', rate: '4.00000000' };
    await prisma.exchangeRate.create({ data });
    await expectUniqueViolation(prisma.exchangeRate.create({ data }));
  });

  it('Product.code', async () => {
    const { product } = await seedChain();
    const { id: _id, ...copy } = product;
    await expectUniqueViolation(prisma.product.create({ data: copy }));
  });

  it('Listing (channel, name)', async () => {
    await seedChain();
    await expectUniqueViolation(
      prisma.listing.create({
        data: {
          channel: 'SHOPEE',
          name: 'China Daily',
          channelCurrency: 'MYR',
        },
      }),
    );
  });

  it('Variation (listingId, productId)', async () => {
    const { listing, product } = await seedChain();
    await expectUniqueViolation(
      prisma.variation.create({
        data: { listingId: listing.id, productId: product.id },
      }),
    );
  });

  it('Order (channel, channelRef)', async () => {
    const { order } = await seedChain();
    const { id: _id, ...copy } = order;
    await expectUniqueViolation(prisma.order.create({ data: copy }));
  });

  it('OrderItem (orderId, channelRef)', async () => {
    const { item } = await seedChain();
    const { id: _id, ...copy } = item;
    await expectUniqueViolation(prisma.orderItem.create({ data: copy }));
  });

  it('Esim (orderItemId, seq)', async () => {
    const { item } = await seedChain();
    await expectUniqueViolation(
      prisma.esim.create({
        data: {
          orderItemId: item.id,
          seq: 1,
          status: 'PENDING',
          providerKey: 'key-2',
        },
      }),
    );
  });

  it('Esim.providerKey', async () => {
    const { item } = await seedChain();
    await expectUniqueViolation(
      prisma.esim.create({
        data: {
          orderItemId: item.id,
          seq: 2,
          status: 'PENDING',
          providerKey: 'key-1',
        },
      }),
    );
  });

  it('Esim.providerRef', async () => {
    const { item, esim } = await seedChain();
    await prisma.esim.update({
      where: { id: esim.id },
      data: { providerRef: 'PV-1' },
    });
    await expectUniqueViolation(
      prisma.esim.create({
        data: {
          orderItemId: item.id,
          seq: 2,
          status: 'PENDING',
          providerKey: 'key-2',
          providerRef: 'PV-1',
        },
      }),
    );
  });

  it('Refund (orderId, channelRef)', async () => {
    const { order } = await seedChain();
    await expectUniqueViolation(
      prisma.refund.create({
        data: { orderId: order.id, channelRef: 'RT-1', status: 'PENDING' },
      }),
    );
  });

  it('RefundItem (refundId, esimId)', async () => {
    const { refund, esim } = await seedChain();
    const data = {
      refundId: refund.id,
      esimId: esim.id,
      active: false,
      buyerRefund: '14.4000',
    };
    await prisma.refundItem.create({ data });
    await expectUniqueViolation(prisma.refundItem.create({ data }));
  });
});

describe('D-2 providerRef', () => {
  it('allows many eSIMs without a provider order number yet', async () => {
    const { item } = await seedChain();
    await prisma.esim.createMany({
      data: [2, 3].map((seq) => ({
        orderItemId: item.id,
        seq,
        status: 'PENDING' as const,
        providerKey: `key-${seq}`,
      })),
    });
    expect(await prisma.esim.count({ where: { providerRef: null } })).toBe(3);
  });
});

describe('D-3 at most one active refund per eSIM', () => {
  it('rejects a second active refund item for the same eSIM', async () => {
    const { order, esim, refund } = await seedChain();
    await prisma.refundItem.create({
      data: {
        refundId: refund.id,
        esimId: esim.id,
        active: true,
        buyerRefund: '14.4000',
      },
    });
    const second = await prisma.refund.create({
      data: { orderId: order.id, channelRef: 'RT-2', status: 'PENDING' },
    });
    await expectUniqueViolation(
      prisma.refundItem.create({
        data: {
          refundId: second.id,
          esimId: esim.id,
          active: true,
          buyerRefund: '14.4000',
        },
      }),
    );
  });

  it('keeps any number of inactive (rejected) refund items', async () => {
    const { order, esim, refund } = await seedChain();
    const second = await prisma.refund.create({
      data: { orderId: order.id, channelRef: 'RT-2', status: 'REJECT' },
    });
    for (const r of [refund, second]) {
      await prisma.refundItem.create({
        data: {
          refundId: r.id,
          esimId: esim.id,
          active: false,
          buyerRefund: '14.4000',
        },
      });
    }
    expect(await prisma.refundItem.count({ where: { esimId: esim.id } })).toBe(
      2,
    );
  });
});

describe('D-4 check constraints', () => {
  it('rejects a product cost of 0', async () => {
    await expectCheckViolation(
      prisma.product.create({
        data: {
          code: 'P-0',
          name: 'Free',
          type: 'DATA_PACK',
          destination: 'TH',
          dataGb: 1,
          days: 7,
          providerCost: '0',
          providerCurrency: 'USD',
        },
      }),
      'product_provider_cost',
    );
  });

  it('rejects a quantity of 0', async () => {
    const { order, variation } = await seedChain();
    await expectCheckViolation(
      prisma.orderItem.create({
        data: {
          orderId: order.id,
          channelRef: 'item-2',
          variationId: variation.id,
          quantity: 0,
          buyerPrice: '14.4000',
          providerCost: '2.4000',
        },
      }),
      'order_item_quantity',
    );
  });

  it('rejects a negative buyer refund', async () => {
    const { refund, esim } = await seedChain();
    await expectCheckViolation(
      prisma.refundItem.create({
        data: {
          refundId: refund.id,
          esimId: esim.id,
          active: true,
          buyerRefund: '-1',
        },
      }),
      'refund_item_buyer_refund',
    );
  });

  it('rejects a lower-case currency code', async () => {
    await expectCheckViolation(
      prisma.listing.create({
        data: { channel: 'LAZADA', name: 'x', channelCurrency: 'myr' },
      }),
      'listing_currency',
    );
  });

  it('rejects a rate between the same currency', async () => {
    await expectCheckViolation(
      prisma.exchangeRate.create({
        data: { fromCurrency: 'MYR', toCurrency: 'MYR', rate: '1.00000000' },
      }),
      'exchange_rate_pair',
    );
  });
});
