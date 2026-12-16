import { Injectable } from '@nestjs/common';
import type { Channel, Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';

const SYNC_SELECT = {
  id: true,
  channel: true,
  channelRef: true,
  name: true,
  variations: {
    select: {
      id: true,
      channelRef: true,
      manualBuyerPrice: true,
      channelBuyerPrice: true,
      product: {
        select: { code: true, providerCost: true, providerCurrency: true },
      },
    },
  },
} as const satisfies Prisma.ListingSelect;

export type ListingForSync = Prisma.ListingGetPayload<{
  select: typeof SYNC_SELECT;
}>;

@Injectable()
export class PriceSyncRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Listings already on the channel (they have a channelRef) */
  findListings(channel: Channel): Promise<ListingForSync[]> {
    return this.prisma.listing.findMany({
      where: { channel, channelRef: { not: null } },
      select: SYNC_SELECT,
      orderBy: { name: 'asc' },
    });
  }

  findListing(listingId: string): Promise<ListingForSync | null> {
    return this.prisma.listing.findFirst({
      where: { id: listingId, channelRef: { not: null } },
      select: SYNC_SELECT,
    });
  }

  /** What the channel shows now, as read back after a push */
  async saveChannelPrices(
    listingId: string,
    prices: { variationRef: string; price: string }[],
  ): Promise<void> {
    for (const line of prices) {
      await this.prisma.variation.updateMany({
        where: { listingId, channelRef: line.variationRef },
        data: { channelBuyerPrice: line.price },
      });
    }
  }
}
