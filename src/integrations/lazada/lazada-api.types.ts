/** Lazada fields as the API returns them, only those we read. */

export interface LazadaOrder {
  order_id: number;
  /** e.g. ["pending"], ["ready_to_ship"], ["canceled"] (doc/06 row 3.1) */
  statuses: string[];
  created_at: string;
  updated_at: string;
}

/** One unit each: two identical items are two order items (doc/06 row 3.6) */
export interface LazadaOrderItem {
  order_item_id: number;
  sku_id: string;
  /** Paid price in the order currency, decimal text such as "99.00" (doc/06 row 3.3) */
  paid_price: string;
  currency: string;
  status: string;
}

export interface LazadaReverseLine {
  trade_order_line_id: number;
  /** In cents except VND (doc/06 row 5.2) */
  refund_amount: number;
  reverse_status: string;
  is_need_refund: boolean;
}

export interface LazadaReverseOrder {
  reverse_order_id: number;
  trade_order_id: number;
  /** CANCEL, RETURN or ONLY_REFUND (doc/06 row 5.4) */
  request_type: string;
  reverse_order_lines: LazadaReverseLine[];
}

export interface LazadaSkuPrice {
  itemId: string;
  skuId: string;
  price: string;
}

export interface LazadaTransaction {
  order_no: string;
  orderItem_no: string;
  /** Signed decimal text; fees are negative (doc/06 rows 6.3, 6.4) */
  amount: string;
  transaction_type: string;
}
