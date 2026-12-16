import { Injectable } from '@nestjs/common';
import type { Channel, Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { DatabaseClient } from '../../prisma/transaction-runner.js';

export type StoredListing = Prisma.ListingGetPayload<{
  include: { variations: { include: { product: true } } };
}>;

export interface VariationInput {
  productId: string;
  /** Carried over when a product moves to another listing */
  manualBuyerPrice: Prisma.Decimal | null;
}

@Injectable()
export class ListingRepository {
  constructor(private readonly prisma: PrismaService) {}

  findChannelListings(channel: Channel): Promise<StoredListing[]> {
    return this.prisma.listing.findMany({
      where: { channel },
      include: { variations: { include: { product: true } } },
      orderBy: { name: 'asc' },
    });
  }

  findListingOfVariation(variationId: string): Promise<StoredListing | null> {
    return this.prisma.listing.findFirst({
      where: { variations: { some: { id: variationId } } },
      include: { variations: { include: { product: true } } },
    });
  }

  async setManualPrice(
    variationId: string,
    manualBuyerPrice: string | null,
  ): Promise<void> {
    await this.prisma.variation.update({
      where: { id: variationId },
      data: { manualBuyerPrice },
    });
  }

  /**
   * Keyed by (channel, name), and variations by (listing, product): saving the
   * same plan again changes nothing and keeps every id.
   */
  async saveListing(
    client: DatabaseClient,
    listing: { channel: Channel; name: string; channelCurrency: string },
    variations: VariationInput[],
  ): Promise<string> {
    const { id } = await client.listing.upsert({
      where: { channel_name: { channel: listing.channel, name: listing.name } },
      create: listing,
      update: { channelCurrency: listing.channelCurrency },
      select: { id: true },
    });
    await client.variation.createMany({
      data: variations.map((variation) => ({ listingId: id, ...variation })),
      skipDuplicates: true,
    });
    await this.removeVariationsExcept(
      client,
      id,
      variations.map((variation) => variation.productId),
    );
    await this.assignMockChannelRefs(client, id);
    return id;
  }

  /**
   * Removes listings that are no longer in the plan. A variation that already
   * has orders is kept, because order items point at it; the validator then
   * reports the product as listed twice so an admin can decide.
   */
  async removeListingsExcept(
    channel: Channel,
    keptNames: string[],
  ): Promise<void> {
    const stale = await this.prisma.listing.findMany({
      where: { channel, name: { notIn: keptNames } },
      select: { id: true },
    });
    for (const { id } of stale) {
      await this.removeVariationsExcept(this.prisma, id, []);
      await this.prisma.listing.deleteMany({
        where: { id, variations: { none: {} } },
      });
    }
  }

  private async removeVariationsExcept(
    client: DatabaseClient,
    listingId: string,
    keptProductIds: string[],
  ): Promise<void> {
    await client.variation.deleteMany({
      where: {
        listingId,
        productId: { notIn: keptProductIds },
        orderItems: { none: {} },
      },
    });
  }

  /**
   * Stand-in for the item and model ids a platform returns when a listing is
   * created there (no real listing creation). Numeric, taken
   * from the last 48 bits of our id, so they fit Shopee item_id/model_id;
   * set once and never changed.
   */
  private async assignMockChannelRefs(
    client: DatabaseClient,
    listingId: string,
  ): Promise<void> {
    const numericRef = `(('x' || right(replace(id::text, '-', ''), 12))::bit(48)::bigint)::text`;
    await client.$executeRawUnsafe(
      `UPDATE listing SET channel_ref = ${numericRef} WHERE id = $1::uuid AND channel_ref IS NULL`,
      listingId,
    );
    await client.$executeRawUnsafe(
      `UPDATE variation SET channel_ref = ${numericRef} WHERE listing_id = $1::uuid AND channel_ref IS NULL`,
      listingId,
    );
  }
}
