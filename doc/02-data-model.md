# 02 · Data model: only what the brief needs

> Written 2026-12-15
> Based on the 6 requirements in `question/README.md` and on `question/provider-api.md`
>
> Design rules (decided 2026-12-15):
>
> 1. **Only what the brief asks for.** Nothing is reserved in the database for later; future ideas go to "Known limitations and next steps" in the README.
> 2. **Only necessary columns.** Every column names the requirement it serves, or the flow that breaks without it (the "Why" column in section 4).
> 3. **No generic columns such as `tier1Value`, `tier2Value`.** Variation options come from the product's own attributes and are not stored again.
> 4. **No past or future tense in names.** No `createdAt`, `deliveredAt`, `isSettled`.
> 5. **No currency in a column name.** Amounts are stored in their own currency, with the currency in its own column.
> 6. **Exchange rates are configurable.** They live in the `ExchangeRate` table; an admin can add or change them with no code change and no restart.
> 7. **One meaning per word.** A word means the same in every table (the vocabulary in section 2). There are only two sides: `channel` and `provider`; never `platform`, `external` or `sale`.
>
> Result: **9 tables**, 8 business tables plus the `ExchangeRate` table.

---

## 1. Storage principles

| #   | Principle                                                                | How                                                                                                                                                                                                                                                                                                                  |
| --- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Store only the business data the brief needs                             | No raw request bodies, import details, processing-state tables or error details. Problems are traced through the logs                                                                                                                                                                                                |
| 2   | Orders **copy a snapshot**                                               | Unit price, cost and exchange rate are copied onto the order and its items when it is placed, so later price or rate changes never change an old order's profit                                                                                                                                                      |
| 3   | Duplicates are stopped by **business unique keys + conditional updates** | No event table for de-duplication. The same push or webhook, however many times it arrives, lands on the same row; status only moves forward through `updateMany where status = ...`                                                                                                                                 |
| 4   | Business data is **never deleted**                                       | Every foreign key is `onDelete: Restrict`                                                                                                                                                                                                                                                                            |
| 5   | Primary keys are **UUID v7**                                             | Ordered by time; website order ids do not reveal the order count                                                                                                                                                                                                                                                     |
| 6   | Our own statuses are **enums**                                           | Native PostgreSQL enums: the database refuses a wrong value                                                                                                                                                                                                                                                          |
| 7   | Amounts are stored **in their own currency**, as **Decimal**             | Whatever currency the channel uses is stored as is. Amounts are `numeric(14,4)`, rounded to the currency's decimals before writing (section 2.4); rates are `numeric(18,8)`. Rounding is HALF_EVEN and happens once, at the last step: one order's amounts are summed in their own currency first and converted once |
| 8   | One order has only two currencies                                        | The **channel currency** (amounts of the buyer and the platform) and the **provider currency** (cost and provider refunds). The order stores both currencies and the rate at order time; its items and refunds follow the order's currencies                                                                         |
| 9   | Exchange rates are **configured in a table**                             | Currency columns hold ISO 4217 codes (3 capital letters, checked by the database). Rates live in `ExchangeRate` and are copied to `Order.exchangeRate` at order time; a missing rate is an application error                                                                                                         |
| 10  | Tables do not depend on a platform                                       | No table or column for one platform; platform differences are handled in the adapters (code)                                                                                                                                                                                                                         |

---

## 2. Naming rules

### 2.0 Two sides only: `channel` and `provider`

| Word       | Meaning             | Covers                                       |
| ---------- | ------------------- | -------------------------------------------- |
| `channel`  | Where we sell eSIMs | Website, Shopee, Lazada (the `Channel` enum) |
| `provider` | Where we buy eSIMs  | The provider API                             |

- Column names use only these two words to say "which side". **Never** `platform`, `external` or `sale`.
- The id of a row in the other side's system is always `channelRef` / `providerRef` (`Ref` = this row's id over there). Not `channelId`, which looks like a foreign key to a Channel table.
- In prose, "platform" means only the marketplaces Shopee and Lazada; "channel" also includes the website.
- The provider API has a parameter called `channelOrderNo`; that is the provider's word (to the provider, we are its channel). We send `Esim.id` in it and keep no column for it, so it does not clash with our naming.

| Table       | Column        | Id in the other system                                                             |
| ----------- | ------------- | ---------------------------------------------------------------------------------- |
| `Listing`   | `channelRef`  | Shopee `item_id`, Lazada `item_id`; empty for the website                          |
| `Variation` | `channelRef`  | Shopee `model_id`, Lazada `SkuId`; empty for the website                           |
| `Order`     | `channelRef`  | Shopee `order_sn`, Lazada `order_id`; the `requestId` for the website              |
| `OrderItem` | `channelRef`  | Lazada `order_item_id`, Shopee `item_id:model_id`; the line number for the website |
| `Refund`    | `channelRef`  | Shopee `return_sn`, Lazada reverse order id; made by us for the website            |
| `Esim`      | `providerRef` | The provider's `orderNo`                                                           |
| `Esim`      | `providerKey` | The `idempotencyKey` we make and send to the provider                              |

### 2.1 Amount columns: `[source]` + `party` + `meaning`

The **party** says whose money it is, which decides its currency:

| Party      | Meaning                                                         | Currency          |
| ---------- | --------------------------------------------------------------- | ----------------- |
| `buyer`    | The buyer pays us, or we refund the buyer                       | Channel currency  |
| `channel`  | The channel settles to us (Shopee escrow, Lazada finance lines) | Channel currency  |
| `provider` | We pay the provider, or the provider credits us back            | Provider currency |

The **meaning** uses only these words, each meaning the same in every table:

| Meaning  | Meaning of the word                                       |
| -------- | --------------------------------------------------------- |
| `Price`  | What the buyer pays for **one** eSIM                      |
| `Cost`   | What we pay the provider for **one** eSIM                 |
| `Total`  | What the buyer paid for a whole order                     |
| `Payout` | What the channel actually settles to us for a whole order |
| `Refund` | What is paid back for **one** eSIM                        |

A **source** is added only when the same amount has more than one version: `manual` (set by an admin) or `channel` (shown on the channel now).

Every amount column:

| Table        | Column              | Reads as                                             |
| ------------ | ------------------- | ---------------------------------------------------- |
| `Product`    | `providerCost`      | What the provider charges us for one                 |
| `Variation`  | `manualBuyerPrice`  | The buyer price an admin set by hand                 |
| `Variation`  | `channelBuyerPrice` | The buyer price the channel shows now                |
| `Order`      | `buyerTotal`        | What the buyer paid for this order                   |
| `Order`      | `channelPayout`     | What the channel settles to us for this order        |
| `OrderItem`  | `buyerPrice`        | What the buyer pays for one (snapshot at order time) |
| `OrderItem`  | `providerCost`      | What we pay for one (snapshot at order time)         |
| `RefundItem` | `buyerRefund`       | What this eSIM refunds to the buyer                  |
| `RefundItem` | `providerRefund`    | What the provider credits us back for this eSIM      |

`OrderItem` and `RefundItem` both have a `buyer` and a `provider` amount, the same shape: the item records "sold for, bought for", the refund item records "refunded to the buyer, credited back by the provider".

### 2.2 Currency and rate columns

| Column                               | Table              | Meaning                                                                 |
| ------------------------------------ | ------------------ | ----------------------------------------------------------------------- |
| `channelCurrency`                    | `Listing`, `Order` | Channel currency: used by amounts starting with `buyer` and `channel`   |
| `providerCurrency`                   | `Product`, `Order` | Provider currency: used by amounts starting with `provider`             |
| `exchangeRate`                       | `Order`            | Rate snapshot at order time: 1 `providerCurrency` = ? `channelCurrency` |
| `fromCurrency`, `toCurrency`, `rate` | `ExchangeRate`     | 1 `fromCurrency` = `rate` `toCurrency`                                  |

### 2.3 Other rules

| Rule                                                           | Example                                            | Not                                                          |
| -------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------ |
| No past or future tense (including adjectives ending in `-ed`) | `orderTime`, `updateTime`, `active`                | `createdAt`, `deliveredAt`, `isSettled`, `unlimited`         |
| Time columns are "noun + `Time`"                               | `orderTime`, `updateTime`                          | `placedAt`                                                   |
| Boolean columns are adjectives, no `is`                        | `active`                                           | `isActive`                                                   |
| No currency code in an amount column                           | `buyerPrice` + `channelCurrency`                   | `priceMyr`, `costUsd`                                        |
| No vague words for amounts                                     | `buyerPrice`, `providerCost`                       | `price`, `cost`, `amount`                                    |
| No table name repeated inside the table                        | `Product.code`, `Order.channelRef`                 | `Product.productCode`, `Order.channelOrderId`                |
| Sides are only `channel` and `provider`                        | `channelRef`, `channelPayout`, `providerRef`       | `externalId`, `platformId`, `platformPayout`, `saleCurrency` |
| No generic column names                                        | Options come from `Product.dataGb`, `Product.days` | `tier1Value`, `attr1`                                        |
| Enum values have no tense either                               | `COMPLETE`, `FAILURE`, `VOID`, `ACCEPT`, `REJECT`  | `DELIVERED`, `APPROVED`                                      |

Prisma uses camelCase; `@@map` / `@map` map tables and columns to snake_case. A test checks the schema's naming.

### 2.4 Currency decimals: a code constant, not in the database

How many decimals a currency has is set by ISO 4217 (MYR and USD 2, JPY 0, KWD 3). It is an international standard, not business configuration, and nobody needs to change it at run time. So it is a constant table in the code (covering all ISO 4217 currencies), with no table or column. It is used to:

- round an amount before it is written;
- convert amounts a platform gives in minor units (for example Lazada's cents).

`Intl` is not used for the decimals: it gives display digits, for example 0 for IDR, while ISO 4217 says 2.

---

## 3. Overview

```mermaid
erDiagram
  Product ||--o{ Variation : "a product appears at most once per channel"
  Listing ||--o{ Variation : "variations"
  Variation ||--o{ OrderItem : "which variation was bought"
  Order ||--o{ OrderItem : ""
  OrderItem ||--o{ Esim : "one row per eSIM"
  Order ||--o{ Refund : ""
  Refund ||--o{ RefundItem : ""
  Esim ||--o{ RefundItem : "which eSIM is refunded"
```

| Part           | Tables                       | Requirement                                                                                |
| -------------- | ---------------------------- | ------------------------------------------------------------------------------------------ |
| Exchange rates | `ExchangeRate`               | Req. 2: configurable rate; rates for any currency pair can be set freely                   |
| Catalogue      | `Product`                    | Req. 1: the 570 provider products                                                          |
| Listings       | `Listing`, `Variation`       | Req. 1: grouping per channel; Req. 2: manual prices, pushing price changes                 |
| Orders         | `Order`, `OrderItem`, `Esim` | Req. 3: intake, one provider order per eSIM, storing the QR code, delivery; Req. 5: profit |
| Refunds        | `Refund`, `RefundItem`       | Req. 4: the three refund cases, buyer refund and provider refund stored apart              |

Req. 6's report is computed from these tables, not stored. The markup comes from configuration (env var). `ExchangeRate` has no foreign key to other tables: an order uses a snapshot of the rate, not a reference.

---

## 4. Columns per table

Common to all: primary key `id String @id @default(uuid(7)) @db.Uuid` (Prisma 7.10 supports `uuid(7)`; Prisma makes it in the application, so `id` has no database default). `id` is not repeated in the tables below.

### `ExchangeRate`: exchange rates an admin can change at any time

| Column         | Type          | Null | Why                                                                                                      |
| -------------- | ------------- | ---- | -------------------------------------------------------------------------------------------------------- |
| `fromCurrency` | char(3)       |      | Provider currency, ISO 4217 code. Only `USD` today                                                       |
| `toCurrency`   | char(3)       |      | Channel currency, ISO 4217 code. `(fromCurrency, toCurrency)` is **unique**                              |
| `rate`         | numeric(18,8) |      | Req. 2: 1 `fromCurrency` = `rate` `toCurrency`. Today 1 USD = 4.00 MYR (brief README line 69)            |
| `updateTime`   | timestamptz   |      | When the rate was changed (returned by `GET /admin/exchange-rates`); the README must state the rate used |

- An admin adds or changes a rate through the API, and it applies at once: later default prices and later orders use it; existing orders keep their own `exchangeRate` snapshot.
- After a rate change, the API checks the 7x limit of the affected listings again (manual prices do not follow the rate, so the ratio can change) and starts a price sync in the background to push the new prices.
- No row is needed when both currencies are the same; the rate is 1.
- The seed writes 1 USD = 4.00 MYR.
- A new currency = a new rate row. The admin API checks the code against the ISO 4217 constant table.
- No change history: every order has its own rate snapshot, and the brief asks for no history.

### `Product`: provider products, 570 rows

| Column             | Type          | Null | Why                                                                                                                                  |
| ------------------ | ------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `code`             | varchar(100)  |      | **Unique**. The `productCode` sent when ordering from the provider                                                                   |
| `name`             | varchar(200)  |      | The provider's product name, shown to the buyer in the order and delivery                                                            |
| `type`             | `ProductType` |      | Req. 1: group by type (daily pass / data plan)                                                                                       |
| `destination`      | varchar(10)   |      | Req. 1: group by country. Country codes sorted and joined with `-`, e.g. `CN`, `HK-MO`                                               |
| `dataGb`           | int           | yes  | The "data" option. Per day for daily passes, in total for data plans. **Null means unlimited** (the provider's `highSpeed` is empty) |
| `days`             | int           |      | The "days" option                                                                                                                    |
| `providerCost`     | numeric(14,4) |      | Req. 2: default price = provider cost × exchange rate × markup                                                                       |
| `providerCurrency` | char(3)       |      | The provider account's settlement currency, ISO 4217 code, `USD` today (provider-api line 16)                                        |

- Options are **not stored again**: a listing's two tiers are "data" and "days", with values taken from `dataGb` and `days`. Daily passes are "data × days", data plans "days × data"; this rule is in the code.
- The unlimited tier has no column either: daily passes with `dataGb` null or ≥ 100 are grouped as unlimited. The 30 Hong Kong & Macau "100GB" products have `dataGb = 100` and are shown to the buyer as "100GB/Day". This rule is in the grouping code and tested.
- Validity (always 60 days), activation type (always automatic) and `ruleDesc` are not used by any flow in the brief, so they have no column.

### `Listing`: one product page on one channel

| Column            | Type         | Null | Why                                                                                                                                                    |
| ----------------- | ------------ | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `channel`         | `Channel`    |      | Req. 1: grouping per channel                                                                                                                           |
| `name`            | varchar(255) |      | Page title, e.g. "China Daily 1–3GB, 4–12 Days". `(channel, name)` is **unique**; a repeated seed updates by it, so the id stays the same              |
| `channelCurrency` | char(3)      |      | The currency this page sells in (ISO 4217 code), used by both buyer prices of its variations. `MYR` on all three channels today (brief README line 68) |
| `channelRef`      | varchar(50)  | yes  | The platform's product id (Shopee `item_id`, Lazada `item_id`). Needed to push prices; empty for the website                                           |

### `Variation`: one option of a listing, mapped to one product

| Column              | Type          | Null | Why                                                                                                                                                                                                                                                       |
| ------------------- | ------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `listingId`         | uuid          |      | Foreign key → `Listing`                                                                                                                                                                                                                                   |
| `productId`         | uuid          |      | Foreign key → `Product`. The brief: "each variation maps to exactly one provider product". `(listingId, productId)` is **unique**                                                                                                                         |
| `manualBuyerPrice`  | numeric(14,4) | yes  | Req. 2: a buyer price set by an admin. **Null uses the default rule** (provider cost × exchange rate × markup)                                                                                                                                            |
| `channelRef`        | varchar(50)   | yes  | The platform's SKU id (Shopee `model_id`, Lazada `SkuId`). Needed to push prices and to match platform orders to variations; empty for the website                                                                                                        |
| `channelBuyerPrice` | numeric(14,4) | yes  | Req. 2: the buyer price the platform shows now. When it differs from the current price, a push is needed; after a push the platform's real price is **read back** and written here, so it is always what the platform really shows. Empty for the website |

- Both buyer prices are in `Listing.channelCurrency`.
- No push queue table: the price sync finds variations whose `channelBuyerPrice` differs from the current price, pushes each listing in one go and reads it back. A failed push is pushed again next round, so retries come for free and nothing is pushed twice.
- "A product appears at most once per channel" is checked by the grouping checker, not by a database constraint.

### `Order`

| Column             | Type          | Null | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------ | ------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `channel`          | `Channel`     |      | Req. 3: orders from three channels                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `channelRef`       | varchar(80)   |      | The platform's order number (Shopee `order_sn`, Lazada `order_id`); for the website, the `requestId` the page sends. `(channel, channelRef)` is **unique**: the same order pushed twice, or many clicks on the website button, make one order                                                                                                                                                                                                                                    |
| `requestHash`      | char(64)      | yes  | Website only: the same `requestId` with different order content gets 409                                                                                                                                                                                                                                                                                                                                                                                                         |
| `status`           | `OrderStatus` |      | Summarized from its eSIMs                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `failureReason`    | varchar(255)  | yes  | One short reason when the order fails or partly fails. Details are in the logs                                                                                                                                                                                                                                                                                                                                                                                                   |
| `email`            | varchar(255)  | yes  | Website only: where the QR code goes. Platform orders deliver through the platform, so no buyer details are stored                                                                                                                                                                                                                                                                                                                                                               |
| `channelCurrency`  | char(3)       |      | ISO 4217 code. The platform's currency for platform orders; `Listing.channelCurrency` for the website                                                                                                                                                                                                                                                                                                                                                                            |
| `buyerTotal`       | numeric(14,4) |      | What the buyer paid. Req. 5: website revenue, and the estimated revenue of a platform order before it settles                                                                                                                                                                                                                                                                                                                                                                    |
| `channelPayout`    | numeric(14,4) | yes  | Req. 5: what the platform actually settles to us (Shopee escrow, the sum of Lazada finance lines). **Null means not settled yet**; profit uses the estimate until then                                                                                                                                                                                                                                                                                                           |
| `providerCurrency` | char(3)       |      | ISO 4217 code. The provider currency at order time (`USD` today)                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `exchangeRate`     | numeric(18,8) |      | The rate copied from `ExchangeRate` at order time: 1 `providerCurrency` = ? `channelCurrency`. Req. 5 asks which rate was used; a later rate change does not change an old order's profit. 1 when both currencies are the same                                                                                                                                                                                                                                                   |
| `orderTime`        | timestamptz   |      | The platform's order time; for the website, when we received it. Req. 6: the report groups by day                                                                                                                                                                                                                                                                                                                                                                                |
| `channelShipTime`  | timestamptz   | yes  | When the order was shipped on its channel (Shopee `ship_order`), or when the channel refused to ship it (logged as an error; a resend would be refused too, so it is not sent again). **Null** means not shipped yet: the order is not done, the last call failed only for now (5xx, 429, network; the sync job sends it again), or the channel needs no shipping (website, Lazada). Written only after the call succeeds, so a crash in between leads to a resend, never a miss |

How `channelPayout` is written: each time, the platform's **full data is fetched again**, the total is worked out and the column is overwritten. Lazada lines are summed per order; Shopee gives the escrow amount. Fetching again gives the same result, so the lines themselves are not stored. An accepted refund clears the column so the next read includes it.

### `OrderItem`

| Column         | Type          | Null | Why                                                                                                                                                                                                        |
| -------------- | ------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `orderId`      | uuid          |      | Foreign key → `Order`                                                                                                                                                                                      |
| `channelRef`   | varchar(80)   |      | The platform's order item id (Lazada `order_item_id`; Shopee `item_id:model_id`; the line number for the website). `(orderId, channelRef)` is **unique**: handling the same order again does not add items |
| `variationId`  | uuid          |      | Foreign key → `Variation`. Which variation was bought; leads to the product to order from the provider                                                                                                     |
| `quantity`     | int           |      | Req. 3: "an item can have quantity > 1". Always 1 on Lazada; can be more on Shopee                                                                                                                         |
| `buyerPrice`   | numeric(14,4) |      | What the buyer pays for one (snapshot, `Order.channelCurrency`). Used to split a partial refund by unit price                                                                                              |
| `providerCost` | numeric(14,4) |      | What we pay for one (snapshot, `Order.providerCurrency`). Req. 5                                                                                                                                           |

### `Esim`: one row per eSIM

| Column          | Type         | Null | Why                                                                                                                                                                                |
| --------------- | ------------ | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `orderItemId`   | uuid         |      | Foreign key → `OrderItem`. The brief: "the QR code / LPA string must be stored against the order item it belongs to"                                                               |
| `seq`           | int          |      | Which eSIM of the item, from 1. `(orderItemId, seq)` is **unique**: splitting the item again does not add eSIMs                                                                    |
| `status`        | `EsimStatus` |      | Where the eSIM is in buying, delivery and refund                                                                                                                                   |
| `providerKey`   | varchar(64)  |      | The `idempotencyKey` for the provider order, **unique**. Saved before `order/create` is called. A timeout retries with the same key; a definite failure (e.g. 5044) gets a new one |
| `providerRef`   | varchar(40)  | yes  | The provider's order number, **unique**. Used by the eSIM sync to query the order and by an admin to ask the provider for a refund                                                 |
| `qrCode`        | text         | yes  | Req. 3: the QR code (LPA string). Not returned by the API once the eSIM is void                                                                                                    |
| `failureReason` | varchar(40)  | yes  | Why this eSIM failed, e.g. `5044`, `DELIVERY`. Decides between a retry with a new key and a person; in a partial failure it says which eSIM failed                                 |
| `updateTime`    | timestamptz  |      | The eSIM sync uses it to find eSIMs stuck in `BUYING` and to space out retries                                                                                                     |

- The provider's `channelOrderNo` is filled with `Esim.id`; no column for it.
- A provider webhook comes back with the `idempotencyKey` and finds the eSIM by `providerKey`. After a key change, a webhook for the old key finds no eSIM and is logged (with the eSIM id and provider order number it carries) and ignored.
- An eSIM with an active refund, or whose order is unpaid or on hold, is never ordered. The claim before ordering is one SQL statement:

```sql
UPDATE esim SET status = 'BUYING', update_time = now()
WHERE id = $1 AND status = 'PENDING'
  AND NOT EXISTS (SELECT 1 FROM refund_item ri WHERE ri.esim_id = esim.id AND ri.active)
  AND EXISTS (SELECT 1 FROM order_item oi JOIN "order" o ON o.id = oi.order_id
              WHERE oi.id = esim.order_item_id AND o.status NOT IN ('PENDING', 'VOID'));
```

- The low-balance pause keeps no state of its own: an eSIM with `status = FAILURE`, `failureReason = '4010'` and no active refund means buying is paused.

### `Refund`: one refund request

| Column       | Type           | Null | Why                                                                                                                                                                                 |
| ------------ | -------------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `orderId`    | uuid           |      | Foreign key → `Order`                                                                                                                                                               |
| `channelRef` | varchar(80)    |      | The platform's refund id (Shopee `return_sn`, Lazada reverse order id); made by us for the website. `(orderId, channelRef)` is **unique**: the same refund pushed twice counts once |
| `status`     | `RefundStatus` |      | `PENDING` holds these eSIMs' delivery; `ACCEPT` voids them; `REJECT` resumes delivery                                                                                               |

### `RefundItem`: which eSIM is refunded, and by how much

| Column           | Type          | Null | Why                                                                                                                                                                                                             |
| ---------------- | ------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `refundId`       | uuid          |      | Foreign key → `Refund`                                                                                                                                                                                          |
| `esimId`         | uuid          |      | Foreign key → `Esim`. Req. 4's partial refund: "refunds 1 of them, the other 2 stay active". `(refundId, esimId)` is **unique**                                                                                 |
| `active`         | boolean       |      | Set to false when the refund is rejected. With a partial unique index, **one eSIM has at most one active refund** (section 6)                                                                                   |
| `buyerRefund`    | numeric(14,4) |      | Req. 4: what this eSIM refunds to the buyer (`Order.channelCurrency`)                                                                                                                                           |
| `providerRefund` | numeric(14,4) | yes  | Req. 4: what the provider credits back for this eSIM (`Order.providerCurrency`), entered by an admin. **Null means not entered yet; 0 means the provider pays nothing back**; profit treats the two differently |

- Platform refund amounts in minor units (e.g. Lazada cents) are converted in the adapter using the currency's decimals (section 2.4); only amounts in their own currency are stored here.
- One eSIM's `buyerRefund` never exceeds its `buyerPrice`: checked in the application with Decimal before writing.

---

## 5. Enums

| Enum           | Values                                                            | Notes                                                                                                                                |
| -------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `Channel`      | `WEBSITE`, `SHOPEE`, `LAZADA`                                     | A new platform adds a value                                                                                                          |
| `ProductType`  | `DAILY_PACK`, `DATA_PACK`                                         | Same as the provider's values                                                                                                        |
| `OrderStatus`  | `PENDING`, `PROCESSING`, `COMPLETE`, `PARTIAL`, `FAILURE`, `VOID` | `PENDING`: cannot be fulfilled yet (unpaid, or a Shopee cancel request is open); `PARTIAL`: some eSIMs succeeded; `VOID`: cancelled  |
| `EsimStatus`   | `PENDING`, `BUYING`, `READY`, `COMPLETE`, `FAILURE`, `VOID`       | Waiting to order → ordered, waiting for the result → QR code received → delivered to the buyer; failed; void (cancelled or refunded) |
| `RefundStatus` | `PENDING`, `ACCEPT`, `REJECT`                                     |                                                                                                                                      |

How an `Esim` moves:

```
PENDING → BUYING → READY → COMPLETE
BUYING  → FAILURE → PENDING (retry with a new key)
any non-final status → VOID
an issue webhook after VOID: store the QR code (its cost counts) but do not deliver
```

Every step is `updateMany where id = ? and status = <old status>`. Zero rows updated means another request already did it, and the step stops. This is why a repeated webhook or push never buys or delivers twice.

---

## 6. Constraints in the migration SQL

Constraints the Prisma schema cannot express are written by hand in the migration:

```sql
-- One eSIM has at most one active refund
CREATE UNIQUE INDEX refund_item_one_active
  ON refund_item (esim_id)
  WHERE active;

-- Currency codes are 3 capital letters; whether a code is in ISO 4217 and has a rate is checked by the application
ALTER TABLE product       ADD CONSTRAINT product_currency  CHECK (provider_currency ~ '^[A-Z]{3}$');
ALTER TABLE listing       ADD CONSTRAINT listing_currency  CHECK (channel_currency ~ '^[A-Z]{3}$');
ALTER TABLE "order"       ADD CONSTRAINT order_currency    CHECK (channel_currency ~ '^[A-Z]{3}$' AND provider_currency ~ '^[A-Z]{3}$');
ALTER TABLE exchange_rate ADD CONSTRAINT exchange_rate_currency CHECK (from_currency ~ '^[A-Z]{3}$' AND to_currency ~ '^[A-Z]{3}$');

-- Exchange rates
ALTER TABLE exchange_rate ADD CONSTRAINT exchange_rate_rate CHECK (rate > 0);
ALTER TABLE exchange_rate ADD CONSTRAINT exchange_rate_pair CHECK (from_currency <> to_currency);
ALTER TABLE "order"       ADD CONSTRAINT order_exchange_rate CHECK (exchange_rate > 0);

-- Basic checks on amounts and quantities
ALTER TABLE product     ADD CONSTRAINT product_provider_cost       CHECK (provider_cost > 0);
ALTER TABLE variation   ADD CONSTRAINT variation_manual_price      CHECK (manual_buyer_price IS NULL OR manual_buyer_price > 0);
ALTER TABLE order_item  ADD CONSTRAINT order_item_quantity         CHECK (quantity >= 1);
ALTER TABLE refund_item ADD CONSTRAINT refund_item_buyer_refund    CHECK (buyer_refund >= 0);
ALTER TABLE refund_item ADD CONSTRAINT refund_item_provider_refund CHECK (provider_refund IS NULL OR provider_refund >= 0);
```

---

## 7. Which constraint stops which duplicate

| Case the brief asks us to stop                                                                                                               | Constraint or method                                                                |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| The same platform order pushed twice; received by both push and poll; Shopee returns a lost push again after a crash before it was confirmed | `Order (channel, channelRef)` unique                                                |
| Many clicks on the website button                                                                                                            | `Order (channel, channelRef = requestId)` unique                                    |
| The same order handled twice, splitting out extra eSIMs                                                                                      | `OrderItem (orderId, channelRef)`, `Esim (orderItemId, seq)` unique                 |
| A provider order retried after a timeout, issuing twice                                                                                      | The same `providerKey` for the same eSIM; the provider de-duplicates by it          |
| Two processes ordering the same eSIM at once                                                                                                 | `PENDING → BUYING` is a conditional update; only one succeeds                       |
| The provider webhook arriving twice, delivering twice                                                                                        | `READY → COMPLETE` is a conditional update; only one succeeds                       |
| The same refund pushed twice                                                                                                                 | `Refund (orderId, channelRef)` unique                                               |
| The same eSIM refunded twice                                                                                                                 | `RefundItem` partial unique index `(esimId) WHERE active`                           |
| A price change pushed twice                                                                                                                  | Only variations whose `channelBuyerPrice` differs from the current price are pushed |
| Platform payout data fetched twice                                                                                                           | The total is worked out again and overwrites `channelPayout`                        |
| Two rates for the same currency pair                                                                                                         | `ExchangeRate (fromCurrency, toCurrency)` unique                                    |

---

## 8. Typical queries

| Case                                              | Query                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Match a Shopee / Lazada order item to a variation | `Variation where channelRef = ?` and its `Listing.channel` is that channel                                                                                                                                                                                                                                                                                                                                                       |
| Find the eSIM of a provider webhook               | `Esim where providerKey = ?` (unique)                                                                                                                                                                                                                                                                                                                                                                                            |
| eSIM sync job                                     | `Esim where status = BUYING and updateTime < now() − 10 min`; `status = READY and updateTime < now() − 2 min` (deliver again); `status = PENDING and updateTime < now() − 2 min` (skipped while buying is paused); and `status = FAILURE` with a retryable reason and `updateTime < now() − 5 min`. All leave out eSIMs with an active `RefundItem`; all but the `BUYING` query also leave out orders that are unpaid or on hold |
| Is buying paused (low balance)                    | `exists Esim where status = FAILURE and failureReason = '4010'` and no active refund                                                                                                                                                                                                                                                                                                                                             |
| Failures                                          | `Esim where status = FAILURE`, and `Order where failureReason is not null`                                                                                                                                                                                                                                                                                                                                                       |
| Current price                                     | `manualBuyerPrice`; if null, `Product.providerCost × ExchangeRate(providerCurrency → Listing.channelCurrency).rate × markup`, rounded to the currency's decimals. A missing rate is an error: the variation is not pushed and it is logged                                                                                                                                                                                       |
| Price changes to push                             | All Shopee and Lazada `Variation`s: work out the current price in the application and compare with `channelBuyerPrice`                                                                                                                                                                                                                                                                                                           |
| Following an order                                | Walk from `Order` along foreign keys to items, eSIMs and refunds; search the logs for the order id for the details                                                                                                                                                                                                                                                                                                               |
| Profit                                            | Load an order with its items, eSIMs and refunds and compute in the application with Decimal: `providerCost` and `providerRefund` are summed in the provider currency first, then converted once with `exchangeRate`                                                                                                                                                                                                              |
| Report                                            | `Order where orderTime in range`, summed by day × channel × destination × channel currency. Different currencies are never added together                                                                                                                                                                                                                                                                                        |

Indexes needed: every foreign key column (PostgreSQL does not create them); `Esim (status, updateTime)`; `Order (orderTime)`.

---

## 9. Tables and columns left out, and why

| Table or column                                | How it is handled instead                                                                                                               |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `ImportBatch`, `ImportRow`                     | The seed prints the import result (new, updated, unchanged, rejected); no need to store it                                              |
| `ListingSet`, `profile`                        | Each channel has one grouping, so `Listing.channel` is enough                                                                           |
| `ListingExclusion`                             | Discarded products and their reasons are worked out and printed by `npm run listings` and written to the README, not stored             |
| `tier1Value`, `tier2Value`, `stableKey`        | Options come from product attributes; a repeated seed matches the old listing by `(channel, name)`                                      |
| `Shop`, `ChannelSku`                           | One shop per channel; shop settings are env vars; platform ids live in `Listing.channelRef` and `Variation.channelRef`                  |
| `PricingConfig`                                | Rates are in `ExchangeRate`; the markup is configuration; the rate is copied to `Order.exchangeRate` at order time                      |
| `PriceOverride`                                | Merged into `Variation.manualBuyerPrice`                                                                                                |
| `PricePushOutbox`                              | Replaced by comparing with `Variation.channelBuyerPrice`                                                                                |
| `ProviderOrderAttempt`                         | Merged into `Esim`: only the current `providerKey` is stored. Old keys go to the logs                                                   |
| `Delivery`                                     | Delivered is `Esim.status = COMPLETE`                                                                                                   |
| `InboundEvent`                                 | De-duplication uses business unique keys and conditional updates (section 7). Raw bodies are logged only on errors                      |
| `ChannelFinanceLine`, `ChannelSettlement`      | The total goes straight into `Order.channelPayout`                                                                                      |
| `iccid`, `profileState`, `providerOrderStatus` | The brief only needs eventType 1; eventTypes 4 and 5 are answered with `0000` and not handled                                           |
| Payment gateway fees                           | Outside the brief; the README states "website revenue is what the buyer paid, no fees deducted"                                         |
| `createdAt`, `updatedAt` everywhere            | Only those a flow or the report uses are kept: `Order.orderTime`, `Order.channelShipTime`, `Esim.updateTime`, `ExchangeRate.updateTime` |
| A `Currency` table, a `decimals` column        | Decimals are the ISO 4217 standard, a code constant; currency codes are format-checked by CHECK constraints                             |

---

## 10. Adding a platform or a currency

A new platform:

1. Add a value to the `Channel` enum (a one-line migration).
2. Write a channel adapter: check signatures, turn platform orders into `Order` + `OrderItem` and platform refunds into `Refund` + `RefundItem`, read the payout into `channelPayout`, push prices, deliver.
3. Add the platform's limits to the channel rules file.

A new currency (e.g. a shop in Singapore):

1. Add a `USD → SGD` rate to `ExchangeRate` through the admin API.
2. Set the new shop's `Listing.channelCurrency` to `SGD`.

Neither changes the table structure.
