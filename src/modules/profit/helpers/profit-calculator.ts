import { allocate } from '../../../common/money/allocate.js';
import {
  roundToCurrency,
  toDecimal,
  type Decimal,
  type DecimalInput,
} from '../../../common/money/money.js';
import type { OrderStatus } from '../../../generated/prisma/client.js';

export interface ProfitEsim {
  /** Shown in the per-eSIM breakdown; tests leave it out */
  id?: string;
  /** Has a QR code: the provider charged for it, even if issued after a refund */
  issued: boolean;
  /** Its accepted refund, if any */
  refund: {
    buyerRefund: DecimalInput;
    providerRefund: DecimalInput | null;
  } | null;
}

export interface ProfitItem {
  destination: string;
  buyerPrice: DecimalInput;
  quantity: number;
  /** Per eSIM, in the provider currency */
  providerCost: DecimalInput;
  esims: ProfitEsim[];
}

export interface ProfitOrder {
  status: OrderStatus;
  channelCurrency: string;
  providerCurrency: string;
  /** The order's snapshot: 1 providerCurrency = ? channelCurrency */
  exchangeRate: DecimalInput;
  buyerTotal: DecimalInput;
  channelPayout: DecimalInput | null;
  items: ProfitItem[];
}

export type RevenueSource = 'CHANNEL_PAYOUT' | 'BUYER_TOTAL' | 'NONE';

export interface ItemProfit {
  destination: string;
  esimsSold: number;
  esimsRefunded: number;
  /** Unrounded, so a report can add many up and round once */
  revenue: Decimal;
  profit: Decimal;
}

/** One eSIM's share of the order profit, for people reading the numbers */
export interface EsimProfit {
  esimId: string | null;
  destination: string;
  /** What the buyer paid for this eSIM, channel currency */
  buyerPrice: string;
  /** Given back to the buyer; null when this eSIM was not refunded */
  buyerRefund: string | null;
  issued: boolean;
  /** Paid to the provider: 0 when it was never issued */
  providerCost: string;
  providerCostConverted: string;
  /** Given back by the provider; null when there is nothing (yet) */
  providerRefund: string | null;
  providerRefundConverted: string;
  /** Refunded and issued, but the admin has not entered the provider's answer */
  awaitingProviderRefund: boolean;
  /**
   * buyerPrice - buyerRefund - cost + provider refund. null when the
   * channel paid one amount for the whole order (settled) or nothing was paid.
   */
  profit: string | null;
}

export interface OrderProfit {
  channelCurrency: string;
  providerCurrency: string;
  exchangeRate: string;
  /** What the buyer paid, before any refund */
  buyerTotal: string;
  revenue: { source: RevenueSource; amount: string };
  /** Accepted refunds to the buyer, channel currency */
  buyerRefunds: string;
  /** Issued eSIMs, provider currency, then converted once */
  providerCost: string;
  providerCostConverted: string;
  /** What the provider credited back for refunded eSIMs */
  providerRefund: string;
  providerRefundConverted: string;
  profit: string;
  /** false while eSIMs are still being bought, the order is unpaid, or a refunded eSIM has no providerRefund entered (R9) */
  final: boolean;
  notes: string[];
  esims: EsimProfit[];
  items: ItemProfit[];
}

const ZERO = toDecimal('0');
const sum = (values: Decimal[]) =>
  values.reduce((total, value) => total.plus(value), ZERO);

/**
 * Profit of one order:
 * - settled (channelPayout set): payout - cost + provider refund; the payout
 *   already has refunds taken off, so buyer refunds are not subtracted again (F1)
 * - not settled, or the website: buyerTotal - buyer refunds - cost + provider refund (F2)
 * - unpaid or cancelled: no revenue
 * Cost and provider refund are added up in the provider currency first and
 * converted once with the order's own rate, so changing a rate later does
 * not change old orders (F3).
 */
export function calculateOrderProfit(order: ProfitOrder): OrderProfit {
  const currency = order.channelCurrency;
  const rate = toDecimal(order.exchangeRate);
  const notes: string[] = [];
  const esims = order.items.flatMap((item) =>
    item.esims.map((esim) => ({ item, esim })),
  );

  const buyerRefunds = sum(
    esims.map(({ esim }) => toDecimal(esim.refund?.buyerRefund ?? '0')),
  );
  const cancelled = order.status === 'VOID' && buyerRefunds.isZero();
  const source: RevenueSource =
    order.status === 'PENDING' || cancelled
      ? 'NONE'
      : order.channelPayout !== null
        ? 'CHANNEL_PAYOUT'
        : 'BUYER_TOTAL';
  if (order.status === 'PENDING')
    notes.push('Not paid yet, or a cancel request is open: no revenue yet');
  if (cancelled) notes.push('Cancelled: no revenue');
  if (source === 'CHANNEL_PAYOUT')
    notes.push('Settled: the payout already has refunds taken off');
  if (source === 'BUYER_TOTAL')
    notes.push('Not settled: buyer total minus buyer refunds');

  const revenue =
    source === 'NONE'
      ? ZERO
      : source === 'CHANNEL_PAYOUT'
        ? toDecimal(order.channelPayout!)
        : toDecimal(order.buyerTotal).minus(buyerRefunds);

  const issued = esims.filter(({ esim }) => esim.issued);
  const providerCost = sum(
    issued.map(({ item }) => toDecimal(item.providerCost)),
  );
  const providerRefund = sum(
    issued.map(({ esim }) => toDecimal(esim.refund?.providerRefund ?? '0')),
  );
  const awaitingCredit = issued.filter(
    ({ esim }) => esim.refund !== null && esim.refund.providerRefund === null,
  ).length;
  if (awaitingCredit > 0)
    notes.push(
      `${awaitingCredit} refunded eSIM(s) wait for the provider refund amount`,
    );
  // Cost counts only issued eSIMs, so while some are still being bought
  // (or the order is not paid yet) the profit can still change
  const stillBuying =
    order.status === 'PROCESSING' || order.status === 'PENDING';
  if (order.status === 'PROCESSING')
    notes.push('eSIMs still being bought: the cost is not complete yet');

  // Each converted amount is rounded once; profit is built from the shown numbers so they add up
  const costConverted = roundToCurrency(providerCost.times(rate), currency);
  const refundConverted = roundToCurrency(providerRefund.times(rate), currency);
  const profit = roundToCurrency(revenue, currency)
    .minus(costConverted)
    .plus(refundConverted);

  return {
    channelCurrency: currency,
    providerCurrency: order.providerCurrency,
    exchangeRate: rate.toFixed(),
    buyerTotal: roundToCurrency(order.buyerTotal, currency).toFixed(),
    revenue: { source, amount: roundToCurrency(revenue, currency).toFixed() },
    buyerRefunds: roundToCurrency(buyerRefunds, currency).toFixed(),
    providerCost: providerCost.toFixed(),
    providerCostConverted: costConverted.toFixed(),
    providerRefund: providerRefund.toFixed(),
    providerRefundConverted: refundConverted.toFixed(),
    profit: profit.toFixed(),
    final: awaitingCredit === 0 && !stillBuying,
    notes,
    esims: esimProfits(order, source, rate),
    items: itemProfits(order, source, rate),
  };
}

/**
 * The same numbers per eSIM. Each amount is rounded on its own, so for
 * catalogue prices the eSIM profits add up to the order profit;
 * profit-calculator.spec.ts checks exactly that.
 */
function esimProfits(
  order: ProfitOrder,
  source: RevenueSource,
  rate: Decimal,
): EsimProfit[] {
  const currency = order.channelCurrency;
  const round = (value: Decimal) => roundToCurrency(value, currency);
  return order.items.flatMap((item) =>
    item.esims.map((esim) => {
      const buyerPrice = round(toDecimal(item.buyerPrice));
      const buyerRefund = esim.refund
        ? round(toDecimal(esim.refund.buyerRefund))
        : null;
      const cost = esim.issued ? toDecimal(item.providerCost) : ZERO;
      const credit =
        esim.issued && esim.refund?.providerRefund != null
          ? toDecimal(esim.refund.providerRefund)
          : null;
      const costConverted = round(cost.times(rate));
      const creditConverted = round((credit ?? ZERO).times(rate));
      const profit =
        source === 'BUYER_TOTAL'
          ? buyerPrice
              .minus(buyerRefund ?? ZERO)
              .minus(costConverted)
              .plus(creditConverted)
              .toFixed()
          : null;
      return {
        esimId: esim.id ?? null,
        destination: item.destination,
        buyerPrice: buyerPrice.toFixed(),
        buyerRefund: buyerRefund?.toFixed() ?? null,
        issued: esim.issued,
        providerCost: cost.toFixed(),
        providerCostConverted: costConverted.toFixed(),
        providerRefund: credit?.toFixed() ?? null,
        providerRefundConverted: creditConverted.toFixed(),
        awaitingProviderRefund:
          esim.issued &&
          esim.refund !== null &&
          esim.refund.providerRefund === null,
        profit,
      };
    }),
  );
}

/** Splits the order revenue over its items by price x quantity, for the report */
function itemProfits(
  order: ProfitOrder,
  source: RevenueSource,
  rate: Decimal,
): ItemProfit[] {
  if (order.items.length === 0) return [];
  const gross =
    source === 'NONE'
      ? ZERO
      : toDecimal(
          source === 'CHANNEL_PAYOUT' ? order.channelPayout! : order.buyerTotal,
        );
  const shares = allocate(
    gross,
    order.items.map((item) => toDecimal(item.buyerPrice).times(item.quantity)),
    order.channelCurrency,
  );
  return order.items.map((item, index) => {
    const refunded = item.esims.filter((esim) => esim.refund !== null);
    const itemBuyerRefunds = sum(
      refunded.map((esim) => toDecimal(esim.refund!.buyerRefund)),
    );
    const revenue =
      source === 'BUYER_TOTAL'
        ? shares[index].minus(itemBuyerRefunds)
        : shares[index];
    const issued = item.esims.filter((esim) => esim.issued);
    const cost = toDecimal(item.providerCost).times(issued.length).times(rate);
    const credit = sum(
      issued.map((esim) => toDecimal(esim.refund?.providerRefund ?? '0')),
    ).times(rate);
    return {
      destination: item.destination,
      esimsSold: item.esims.length,
      esimsRefunded: refunded.length,
      revenue,
      profit: revenue.minus(cost).plus(credit),
    };
  });
}
