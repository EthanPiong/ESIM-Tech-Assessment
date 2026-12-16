import type { OrderView } from '../orders.repository.js';

/** The order as the API shows it: a refunded (VOID) eSIM never shows its QR code */
export function toOrderResponse(order: OrderView) {
  return {
    id: order.id,
    channel: order.channel,
    channelRef: order.channelRef,
    status: order.status,
    failureReason: order.failureReason,
    channelCurrency: order.channelCurrency,
    buyerTotal: order.buyerTotal.toFixed(),
    orderTime: order.orderTime,
    items: order.items.map((item) => ({
      id: item.id,
      channelRef: item.channelRef,
      product: item.variation.product.name,
      productCode: item.variation.product.code,
      quantity: item.quantity,
      buyerPrice: item.buyerPrice.toFixed(),
      esims: item.esims.map((esim) => ({
        id: esim.id,
        seq: esim.seq,
        status: esim.status,
        failureReason: esim.failureReason,
        qrCode: esim.status === 'VOID' ? null : esim.qrCode,
      })),
    })),
    refunds: order.refunds.map((refund) => ({
      id: refund.id,
      channelRef: refund.channelRef,
      status: refund.status,
      items: refund.items.map((item) => ({
        id: item.id,
        esimId: item.esimId,
        active: item.active,
        buyerRefund: item.buyerRefund.toFixed(),
        providerRefund: item.providerRefund?.toFixed() ?? null,
      })),
    })),
  };
}
