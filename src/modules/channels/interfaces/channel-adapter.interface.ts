import type { Channel } from '../../../generated/prisma/client.js';
import type { ListingRules } from '../constants/channel-rules.js';

/** Injection token for Map<Channel, ChannelAdapter> */
export const CHANNEL_REGISTRY = Symbol('CHANNEL_REGISTRY');
export type ChannelRegistry = ReadonlyMap<Channel, ChannelAdapter>;

/** Where an order stands on its channel, in our words. */
export type CommonOrderState =
  | 'UNPAID'
  | 'PAID'
  /** The buyer asked to cancel and the channel has not decided: hold, it may still go on */
  | 'CANCEL_REQUEST'
  | 'CANCELLED';

export interface CommonOrderItem {
  /** The channel's order item id (doc/02 OrderItem.channelRef) */
  channelRef: string;
  /** Matches Variation.channelRef; on the website, the variation id itself */
  variationRef: string;
  quantity: number;
  /** Unit price the buyer paid, decimal text in the order currency */
  buyerPrice: string;
}

/** An order in the one shape the order flow knows */
export interface CommonOrder {
  channel: Channel;
  channelRef: string;
  state: CommonOrderState;
  channelCurrency: string;
  buyerTotal: string;
  orderTime: Date;
  items: CommonOrderItem[];
  email?: string;
}

export type CommonRefundState = 'PENDING' | 'ACCEPT' | 'REJECT';

export interface CommonRefundLine {
  /** OrderItem.channelRef of the refunded line */
  orderItemRef: string;
  /** How many eSIMs of that line are refunded */
  units: number;
  /** What the buyer gets back for those units, decimal text */
  buyerRefund: string;
  /** The exact eSIMs, when the buyer or an admin picked them */
  esimIds?: string[];
}

export interface CommonRefund {
  /** The channel's refund id (doc/02 Refund.channelRef) */
  channelRef: string;
  /** Order.channelRef of the refunded order */
  orderRef: string;
  state: CommonRefundState;
  lines: CommonRefundLine[];
}

/** What a push (or a missed push fetched later) asks us to look at */
export type ChannelEvent =
  | { kind: 'ORDER'; orderRef: string }
  | { kind: 'REFUND'; refundRef: string }
  | { kind: 'IGNORED'; reason: string };

/** A batch of missed events; confirm only after every event is stored */
export interface MissedBatch {
  events: ChannelEvent[];
  confirm(): Promise<void>;
}

export interface PriceLine {
  /** Variation.channelRef */
  variationRef: string;
  price: string;
}

export interface EsimDelivery {
  orderRef: string;
  orderItemRef: string;
  esimId: string;
  qrCode: string;
  email: string | null;
}

/**
 * How we talk to one channel. Optional methods are features a
 * channel does not have; jobs skip a channel without them instead of
 * branching on the channel name (A6).
 */
export interface ChannelAdapter {
  readonly channel: Channel;
  readonly rules: ListingRules;
  /**
   * When to answer a push: AFTER_WRITE stores the order first (Shopee: an
   * answered push is never resent, doc/05 5.9); BEFORE_WRITE answers first
   * (Lazada: 500 ms, doc/06 4.4).
   */
  readonly pushAnswer?: {
    order: 'AFTER_WRITE' | 'BEFORE_WRITE';
    deadlineMs: number;
  };

  /** Verifies the signature and reads the push; throws InvalidPushSignatureError */
  parsePush?(
    rawBody: Buffer,
    headers: Record<string, string | undefined>,
  ): ChannelEvent[];
  /** Events the push may have missed */
  fetchMissed?(): AsyncIterable<MissedBatch>;
  getOrder?(orderRef: string): Promise<CommonOrder | null>;
  getRefund?(refundRef: string): Promise<CommonRefund | null>;
  /** What the channel settles to us for the order, decimal text; null = not settled */
  getPayout?(orderRef: string, orderTime: Date): Promise<string | null>;
  /** Pushes every price of one listing in one request */
  pushPrices?(listingRef: string, prices: PriceLine[]): Promise<void>;
  readPrices?(listingRef: string): Promise<PriceLine[]>;
  /** Hands one eSIM to the buyer */
  deliver(delivery: EsimDelivery): Promise<void>;
  /** Called once every eSIM of the order has a final state (Shopee ships the whole order) */
  completeOrder?(orderRef: string): Promise<void>;
}
