/** Shopee fields as the API returns them (snake_case), only those we read. */

export interface ShopeeOrderItem {
  item_id: number;
  model_id: number;
  model_quantity_purchased: number;
  /** Unit price after discounts, in the order currency */
  model_discounted_price: number;
}

export interface ShopeeOrder {
  order_sn: string;
  order_status: string;
  currency: string;
  total_amount: number;
  /** Unix seconds */
  create_time: number;
  item_list: ShopeeOrderItem[];
}

export interface ShopeePushMessage {
  shop_id: number;
  /** Push code: 3 order status, 29 return updates (doc/05 rows 5.3, 5.4) */
  code: number;
  timestamp: number;
  data: Record<string, unknown>;
}

export interface ShopeeLostPushPage {
  messages: ShopeePushMessage[];
  hasNextPage: boolean;
  lastMessageId: number | null;
}

export interface ShopeeReturnItem {
  item_id: number;
  model_id: number;
  /** Units returned (doc/05 row 6.4) */
  amount: number;
  item_price: number;
  /** Only for shops whitelisted for partial quantity refunds (doc/05 row 6.5) */
  refund_amount?: number;
}

export interface ShopeeReturn {
  return_sn: string;
  order_sn: string;
  /** REQUESTED, ACCEPTED, CANCELLED, JUDGING, CLOSED, PROCESSING, SELLER_DISPUTE (doc/05 row 6.3) */
  status: string;
  currency: string;
  refund_amount: number;
  item: ShopeeReturnItem[];
}

export interface ShopeeModelPrice {
  model_id: number;
  original_price: number;
}
