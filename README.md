# eSIM product and order system

One backend for our three sales channels (our **website**, **Shopee MY** and **Lazada MY**) and one eSIM **provider**. It covers:

- grouping the provider's 570 products into listings for each channel;
- prices and pushing price changes to the channels;
- taking in orders and buying one eSIM per unit, safely against duplicates;
- refunds;
- profit per order;
- a profit report.

### Quick start

**Option A: Docker only** (no Node needed)

```bash
docker compose up --build
```

Starts PostgreSQL 16 and the API on http://localhost:3000, runs the migrations, seeds the catalogue, and turns the sync jobs off, so nothing calls the real Shopee or Lazada APIs. The admin key is `ADMIN_API_KEY` in `.env.example`; those values are fake and for local use only.

**Option B: local** (Node 26+, as `engines` in package.json says)

```bash
npm ci
npm run db:generate        # the Prisma client, into src/generated/prisma
cp .env.example .env       # every key is validated at startup
npm run db:up              # PostgreSQL on localhost:5433 (databases esim and esim_test)
npm run db:migrate         # prisma migrate deploy
npm run seed               # exchange rate 1 USD = 4.00 MYR, 570 products, listings on all channels
npm test                   # all 378 tests
npm start                  # http://localhost:3000
```

### Where to look first

The first five rows follow the brief's "How we review" list, in its order.

| Brief: how we review | Code | Docs | Tests |
|---|---|---|---|
| 1. Listing grouping and its reasoning | `src/modules/catalog/grouping/` (planner, rectangle partition, checker) | [3. Listing grouping](#3-listing-grouping)<br><br>[doc/07 Listing grouping](doc/07-listing-grouping.md)<br><br>[LISTINGS.md](LISTINGS.md) (output) | `test/unit/catalog/listing-*.spec.ts`, `test/unit/catalog/rectangle-partition.spec.ts`, `test/db/listings.db-spec.ts` |
| 2. Data model | `prisma/schema.prisma`, `prisma/migrations/` | [2. Database structure](#2-database-structure)<br><br>[doc/02 Data model](doc/02-data-model.md)<br><br>[doc/02 ER diagram](doc/02-erd.html) | `test/db/constraints.db-spec.ts` |
| 3. Orders, idempotency and refunds | `src/modules/orders/`, `src/modules/esim/`, `src/modules/refunds/` | [6. Order intake](#6-order-intake-push-vs-poll)<br><br>[7. Provider integration](#7-provider-integration)<br><br>[doc/01 Project guide](doc/01-project.md)<br><br>[doc/03 Data correctness](doc/03-data-correctness.md) | [5. Tests › Key tests](#key-tests); `test/orders.e2e-spec.ts`, `test/esim.e2e-spec.ts`, `test/refunds.e2e-spec.ts`, `test/scenarios/` |
| 4. Code clarity and tests | [1. Framework, database and libraries](#1-framework-database-and-libraries) (folder layout and its rules) | [5. Tests](#5-tests) (four test layers) | `test/rules/architecture.spec.ts` (layering checked by a test) |
| 5. README | this file; [`doc/01-project.md`](doc/01-project.md) is the guide to the code | | |
| Price sync and checks | `src/modules/pricing/`, `src/modules/catalog/grouping/price-warnings.ts` | [6. Order intake › Price changes](#price-changes-to-shopee-and-lazada)<br><br>[6. Order intake › Checks on a price](#checks-on-a-price) | `test/pricing.e2e-spec.ts` |
| Profit | `src/modules/profit/helpers/profit-calculator.ts` | [8. Profit](#8-profit) | `test/unit/profit/profit-calculator.spec.ts` |
| Platform rules | `src/modules/channels/constants/channel-rules.ts` | [doc/05 Shopee rules](doc/05-shopee-official-rules.md)<br><br>[doc/06 Lazada rules](doc/06-lazada-official-rules.md)<br><br>(with screenshots and sources) | [5. Tests › Key tests](#key-tests) |

There is no UI: the brief calls it optional, so the flows are shown through the API, the seed and the scenario tests ([5. Tests › Scenario walkthroughs](#scenario-walkthroughs)). The brief itself is in [`question/`](question/README.md). The project guide is [`doc/01-project.md`](doc/01-project.md).

---

## 1. Framework, database and libraries

| Choice | Why |
|---|---|
| **TypeScript + NestJS 12** (with `NodeAdapter`) | Everything the design needs has a standard NestJS form, so the code follows patterns a reviewer already knows: <br>• channel adapters are custom providers;<br>• the three sync jobs use `@nestjs/schedule`;<br>• config is validated by `@nestjs/config`, and the app refuses to start on a bad value;<br>• webhook signatures are checked on the raw body (`rawBody: true`). |
| **PostgreSQL 16** via **Prisma 7** (`@prisma/adapter-pg`) | Prisma was required. PostgreSQL gives:<br>• true fixed-point `numeric` for money;<br>• partial unique indexes (one active refund per eSIM);<br>• native enums;<br>• advisory locks, so only one instance runs each job;<br>• real concurrency, so the race tests mean something. |
| **Zod 4** | One validator for env vars, request bodies and catalogue rows. NestJS's `StandardSchemaValidationPipe` uses it directly. Amounts arrive as decimal strings, and Zod checks them without class-transformer tricks. Request DTOs are strict objects: an unknown field is a 400, the same as `forbidNonWhitelisted` in class-validator. |
| **Prisma.Decimal** | All money maths is decimal, never JS floats. Rounding is HALF_EVEN, done once at the last step. |
| **pino** | Wrapped as a NestJS `LoggerService`. It writes JSON lines to `logs/app.YYYY-MM-DD.N.log`, kept for 14 days. Every line carries the `requestId`, and the `orderId` / `esimId` once known, so `grep <orderId> logs/*.log` shows the whole story of an order. |
| **Vitest** | Fast. Projects split pure unit tests from tests that hit the database. |
| **oxlint**, Prettier | Type-aware lint and formatting. `npm run lint` and `npm run typecheck` both report 0 issues. |

Code layout (`src/`):

```
webhooks/          the URLs third parties call, checked by signature, not the admin key:
  provider/        POST /webhooks/provider
  channels/        POST /webhooks/channels/<channel> (one controller; each channel's
                   differences live in its adapter in modules/channels)
                   The controllers only receive and pass the work to services in modules/
modules/
  channels/        one adapter per channel: turns each platform's API into our common shapes
                   (CommonOrder, CommonRefund, ChannelEvent, PriceLine, EsimDelivery), behind
                   CHANNEL_REGISTRY; used by channel-events, esim, pricing and profit
  channel-events/  everything a channel sends us: pushes (from webhooks/) and the poll for
                   missed ones; hands orders to orders/ and refunds to refunds/
  catalog/         catalogue import (used by the seed), grouping into listings, admin prices
  pricing/         buyer price, exchange rates, price sync to Shopee and Lazada
  orders/          the website checkout, storing an order once, reading it back
  esim/            buying from the provider, handling its webhook, the eSIM sync, delivery
  refunds/         refunds from every channel, the provider refund amount (and the list
                   of refunds still waiting for it)
  profit/          profit per order, the report
integrations/      third-party API clients: provider, shopee, lazada (signing, tokens, HTTP)
common/            logger, money, locks, background tasks, jobs, guards
cli/               npm run scripts (seed, listings, poll, sweep, push-prices, profit, report)
```

Why it is split this way: `webhooks/` sits outside `modules/` so the entry points used by outside systems are kept apart from the ones our own website and admin use; a Nest module with no controller of its own is normal (as `channels` is). Dependencies only point down, business modules → `channels` → `integrations`. `integrations/shopee` knows *how to call* Shopee; `channels/shopee` knows *what Shopee's data means to us*. No business module ever checks which channel it is dealing with, so a new channel is one folder in `integrations/` and one in `channels/`. Inside a module, the Nest classes (module, controller, service, repository, job) sit at the top, as in the NestJS docs; everything else goes in a folder that says what it is: `dto/`, `interfaces/`, `helpers/` (plain functions), `constants/`, `exceptions/`.

These rules are enforced by `test/rules/architecture.spec.ts`:

- only `*.repository.ts` files use `PrismaService`;
- controllers never use repositories;
- integrations and channels never import business modules;
- there are no module cycles;
- channel names appear only under `modules/channels`;
- `orders` never imports `refunds` or `channel-events`;
- every webhook controller is in `webhooks/`, and nothing but `app.module.ts` imports it;
- a module keeps only Nest classes at its top level; `helpers/` have no `@Injectable` and no database access.

## 2. Database structure

Nine tables. The full walk-through, with a reason for every column, is in [`doc/02-data-model.md`](doc/02-data-model.md). An interactive diagram is in [`doc/02-erd.html`](doc/02-erd.html).

```mermaid
erDiagram
  ExchangeRate { char3 fromCurrency char3 toCurrency decimal rate }
  Product ||--o{ Variation : "sold as"
  Listing ||--o{ Variation : has
  Variation ||--o{ OrderItem : "ordered as"
  Order ||--o{ OrderItem : has
  OrderItem ||--o{ Esim : "one per unit"
  Order ||--o{ Refund : has
  Refund ||--o{ RefundItem : has
  Esim ||--o{ RefundItem : "refunded by"
  Product { text code UK enum type text destination int dataGb int days decimal providerCost char3 providerCurrency }
  Listing { enum channel text name char3 channelCurrency text channelRef }
  Variation { decimal manualBuyerPrice decimal channelBuyerPrice text channelRef }
  Order { enum channel text channelRef enum status decimal buyerTotal decimal channelPayout decimal exchangeRate char3 channelCurrency char3 providerCurrency text failureReason }
  OrderItem { text channelRef int quantity decimal buyerPrice decimal providerCost }
  Esim { int seq enum status text providerKey UK text providerRef UK text qrCode text failureReason }
  Refund { text channelRef enum status }
  RefundItem { bool active decimal buyerRefund decimal providerRefund }
```

### Why it is shaped this way

- **The eSIM is the unit of work.** The brief says to buy one eSIM per unit, so `Esim` has one row per unit, and `(orderItemId, seq)` is unique. Its status (`PENDING → BUYING → READY → COMPLETE`, or `FAILURE` / `VOID`) records what still needs doing. A restart loses nothing, and the sync job picks up from the status.
- **No event table, no error table.** Duplicates are stopped by business keys:
  - `Order (channel, channelRef)`
  - `OrderItem (orderId, channelRef)`
  - `Esim (orderItemId, seq)` and `providerKey`
  - `Refund (orderId, channelRef)`
  - `RefundItem (refundId, esimId)`

  On top of that, every status change is a conditional `UPDATE … WHERE status = <expected>`. However often a push or webhook arrives, it lands on the same row and the same transition. Error details go to the log, never the database; a row keeps only a short `failureReason`.
- **One active refund per eSIM** is a partial unique index (`refund_item_one_active`), so the database itself refuses to refund one eSIM twice. Purchases and deliveries also check, in the same SQL statement, that no active refund exists. A refund that arrives mid-purchase therefore always wins.
- **Money.**
  - Amounts are `Decimal(14,4)` in their original currency; rates are `Decimal(18,8)`.
  - Column names never contain a currency. Each amount has a currency column (`Product.providerCurrency`, `Listing.channelCurrency`, `Order.channelCurrency` / `providerCurrency`).
  - The order keeps the `exchangeRate` it was placed with, so changing a rate never changes old orders.
  - `test/rules/schema-rules.spec.ts` checks every money column against a written map of where its currency lives.
- **Names say whose amount it is** ([doc/02 › 2.1 Amount columns](doc/02-data-model.md#21-amount-columns-source--party--meaning)):
  - `buyerPrice`, `buyerTotal` and `buyerRefund` are amounts the buyer pays or gets back;
  - `providerCost` and `providerRefund` are what the provider charges or credits;
  - `channelPayout` is what the platform settles to us;
  - `manualBuyerPrice` is the admin override; `channelBuyerPrice` is the price read back from the channel.

  IDs in other systems are always `channelRef` or `providerRef`.
- **New channels and currencies need no new tables or columns.** A channel is one more `Channel` enum value; tables are never per platform. A currency is one more `ExchangeRate` row.

## 3. Listing grouping

`npm run listings` builds the listings from the database, checks them, and writes [`LISTINGS.md`](LISTINGS.md) (every listing with its variations, days, product code and price). The worked examples and the rejected alternatives are in [`doc/07-listing-grouping.md`](doc/07-listing-grouping.md).

| Channel | Listings | Variations | Discarded | Highest ÷ lowest price (worst listing) | Platform limit |
|---|---|---|---|---|---|
| Website | 10 | 570 | 0 | 79.78× | none |
| Shopee MY | 34 | 570 | 0 | 6.95× | ≤ 2 tiers, ≤ 50 SKUs, ratio ≤ 7.00× |
| Lazada MY | 11 | 570 | 0 | 79.78× | ≤ 2 tiers, ≤ 60 SKUs; no ratio limit (see [10. Key assumptions and trade-offs](#10-key-assumptions-and-trade-offs)) |

- **Unit:** destination × type, as the brief asks. Each unit is a grid: data tier × days for day passes, days × data for data plans.
- **Cut:** each grid is split into full rectangles of contiguous ranges (`rectangle-partition.ts`, exact dynamic programming). Contiguous ranges keep names readable, such as "China Daily 1GB/2GB/3GB, 5–9 Days".
- **Objectives, in order:** most products covered; fewest listings; Unlimited alone when that costs no extra listing; balanced SKU counts; a fixed tie-breaker. Shuffling the input gives the same output (test L7).
- **Ratio:** checked on the final channel price, after rounding and using the admin price if one is set. Exactly 7.00× is allowed.
- **Checker:** `listing-checker.ts` re-reads listings and prices from the database, and checks that no product is listed twice on one channel.
- The seed reads the provider's JSON. The CSV holds the same 570 rows, checked in [doc/04](doc/04-data-validation.md).

**Data findings and how we handle them** (full evidence in [doc/04 › 3. Anomalies and traps](doc/04-data-validation.md#3-anomalies-and-traps)):

| Finding in the provider data | How we handle it | Why | Proof |
|---|---|---|---|
| Hong Kong & Macau "100GB/Day" has a `productCode` ending in `Unlimited`, but its name and `highSpeed` say 100GB/Day | Stored as 100GB/Day. Only a day pass with no cap, or with 100GB/day or more, joins the unlimited tier | It has a daily cap, so calling it Unlimited would mislead buyers | C2; `product-attributes.spec` "stores a day pass without highSpeed as unlimited" |
| China 1GB plan costs more for 5 days than for 7 days (8.76 against 8.40 MYR) | Kept at the provider's price. The listings check flags `PRICE_INVERSION` on every channel, and an admin must fix the price or confirm it | The price is the provider's. Changing it silently would hide the data problem | C5; L11; `price-warnings.spec` "flags less data for the same days costing more" |
| Hong Kong & Macau is two country codes (`HK`, `MO`) and has 120 day passes | One destination, `HK-MO`. Its 4 × 30 grid goes through the planner | The data treats it as one destination. Splitting it would double the SKUs to 240 and duplicate their IDs | C1; `listing-planner.spec` "keeps HK-MO 100GB/Day with 3GB on Shopee only…" |
| `productCode` has no fixed shape (day count, type marker and operator codes sit in different places) | Never parsed. Attributes come from `productType`, `usagePeriod`, `highSpeed` and `dataTotal` | The format is undocumented. Parsing it would fail silently when it changes | C6 |
| Day and data options are not a regular sequence (China 1–10, 12, 15, 20, 25, 30; data plans 1, 3, 5, 10, 20, 30, 50GB) | The checks compare only the options that exist. Nothing assumes equal steps | Adding 1 to a day count, or assuming equal steps, gives wrong answers | L11; L4 |
| `validityPeriod` is 60 on every product | Not read. The plan length is `usagePeriod`. The activation window is not shown to buyers yet ([12. Limitations and next steps](#12-limitations-and-next-steps)) | 60 is the time to activate after purchase, not the plan length | No test: the field is unused. Tracked in [12. Limitations and next steps](#12-limitations-and-next-steps) |
| Rounding must match the channel's 7× rule | Rounded once, at the end, with HALF_EVEN. The 7× check uses that same saved price | A check on an unrounded price could pass a price the channel then refuses | `buyer-price.spec` "rounds once at the end with HALF_EVEN"; P3 |
| Bad rows in the file (zero price, missing data field, duplicate code) | Each row is judged alone. A bad row is rejected with its reason and row number, and the others are stored | One bad row should not stop the other 569 | C8 |

## 4. API and scripts

### API

The **public API**:

| Method and path | Purpose |
|---|---|
| `POST /api/request-id` | Gets a signed one-time id for a checkout |
| `POST /orders` | Places a website order with that `requestId` |
| `GET /orders/:id` | Shows the order; a refunded eSIM's QR code is hidden |

The **webhooks** (signature checked):

| Path | Sender |
|---|---|
| `POST /webhooks/provider` | The eSIM provider |
| `POST /webhooks/channels/shopee` | Shopee |
| `POST /webhooks/channels/lazada` | Lazada |

The **admin API** (header `x-admin-key`):

| Method and path | Purpose |
|---|---|
| `GET /admin/listings?channel=` | One channel's listings with their checks: rule violations, price warnings, discarded products |
| `PUT /admin/variations/:id/price` | Sets a manual price; `null` returns to the default price. A rule break is 422; a price warning is 409 until named in `confirmWarnings` |
| `GET /admin/exchange-rates`, `PUT /admin/exchange-rates` | Reads or changes exchange rates; a change answers with the listings that now break a rule or carry a price warning |
| `POST /orders/:orderRef/refunds` | Records a website refund |
| `GET /admin/refund-items/awaiting-provider-refund` | Refunds still waiting for the provider refund amount, oldest first, at most 100 |
| `PUT /admin/refund-items/:id/provider-refund` | Enters the provider refund amount |
| `GET /orders/:id/profit` | Profit of one order, also split per eSIM |
| `GET /reports/profit?from=&to=` | The profit report. Both dates are required, at most 92 days |

**Scripts.** Each one runs the same code as the scheduled job or the API.

| Script | What it does |
|---|---|
| `npm run listings` | Prints the listings and writes `LISTINGS.md`; exits non-zero on a violation |
| `npm run sweep` | Runs one round of the eSIM sync |
| `npm run poll` | Fetches channel orders the push missed |
| `npm run push-prices` | Runs one round of the price sync |
| `npm run profit` | Profit of every order |
| `npm run report -- --from 2026-12-01 --to 2026-12-31` | The profit report |

`poll` and `push-prices` call the real Shopee and Lazada APIs with the credentials in `.env`. The tests use fakes instead.

## 5. Tests

`npm test` runs 45 files and 378 tests in four Vitest projects:

| Project | Where | What |
|---|---|---|
| `unit` | `test/unit/**/*.spec.ts`, `test/rules/**/*.spec.ts`, `test/integration/**/*.spec.ts` | Grouping, pricing, money, signatures, adapters, profit maths; repo rules that read the source, Prisma schema and `.env.example`; log files written to disk |
| `db` | `test/**/*.db-spec.ts` | Database constraints, repository SQL, listings stored and validated from the database |
| `e2e` | `test/**/*.e2e-spec.ts` | The whole app over HTTP with a fake provider, fake Shopee and fake Lazada, against the `esim_test` database |
| `scenario` | `test/scenarios/*.scenario.ts` | Walkthroughs of the brief's scenarios that also print each step |

### Scenario walkthroughs

These print what happens and also assert it:

```bash
npm run scenario:orders    # one order per channel, 2 items / 3 units; same push and same webhook twice
npm run scenario:failures  # 5044 issue failure, timeout, sweep repairs; a permanent failure kept on the order with its reason
npm run scenario:refunds   # 3 refund cases x 3 channels: buyer refund, provider refund, profit
npm run scenario:pricing   # 7x refused / exactly 7x saved / Lazada unlimited; warnings confirmed by name; pushed and read back
npm run scenarios          # all four
```

### Key tests

Each brief requirement and the test that proves it. The full list is in the test files.

| Requirement | Test |
|---|---|
| Same order pushed twice: each eSIM bought once | O1 `test/orders.e2e-spec.ts` |
| Website: repeated clicks with one `requestId` make one order | O3 `test/orders.e2e-spec.ts` |
| Provider webhook sent twice: delivered once; bad signature refused | O9, O10 `test/esim.e2e-spec.ts` |
| Buy 3, refund 1: its QR code hidden, the other two kept, profit recalculated (all 3 channels) | R11 `test/refunds.e2e-spec.ts` (`it.each`); the hand-worked cases in `test/unit/profit/profit-calculator.spec.ts` |
| Same refund twice is one refund; a second refund of one eSIM is refused | R6 `test/refunds.e2e-spec.ts` |
| Shopee 7×: exactly 7× saved, above 7× refused | P3 `test/pricing.e2e-spec.ts` |
| Price push retried with backoff; a refusal waits for the next round | P5, P9 `test/pricing.e2e-spec.ts` |

## 6. Order intake: push vs poll

**Push first, with a low-frequency pull as backup.** No party guarantees delivery forever:

- the provider resends its webhook for at most 2 hours ([provider-api › 7.1 Rules](question/provider-api.md#71-rules));
- Shopee retries 3 times over about 3 hours ([doc/05](doc/05-shopee-official-rules.md) row 5.10);
- Lazada retries at most 12 times, every 30 minutes, and stops when authorization lapses ([doc/06](doc/06-lazada-official-rules.md) rows 4.4 and 4.8).

So a backup is needed, sized to each party's rules:

| Source | Push handling | Backup |
|---|---|---|
| **Shopee** | Verify, **store, then answer 2xx** within 2.5 s. If storing fails, answer non-2xx so Shopee retries. | Every 30 min, `get_lost_push_message` (kept for 3 days). Confirm with `confirm_consumed_lost_push_message` **only after** the write. |
| **Lazada** | Verify and **answer 200 at once** (Lazada wants an answer within 500 ms), then fetch and store in the background. | Every 30 min, fetch orders updated since the last successful pull minus 1 hour. After a restart, look back 3 days. This is the "consume push, pull with low frequency" advice from Lazada's own docs. |
| **Website** | Synchronous API call with a signed `requestId`. | Not needed: the website gets the answer directly. |
| **Provider** | Verify, **store, then answer `0000`**; deliver after answering. | The eSIM sync job runs every minute. It queries orders whose webhook is late, resends requests that never arrived (same key), buys again after retryable failures (new key), and marks `TIMEOUT` after 24 h. |

All three jobs:

- run inside the server process with `@nestjs/schedule` (`SYNC_JOBS_ENABLED`);
- take a PostgreSQL advisory lock, so only one instance runs each job;
- cap each round's batch;
- keep all pending work as database state, so a restart loses nothing.

**Adding a channel** (for example TikTok Shop):

1. add a `Channel` enum value and a migration;
2. write one adapter that implements `ChannelAdapter` (parse push, fetch missed, get order / refund / payout, push prices, deliver);
3. register it in `CHANNEL_REGISTRY` and add its config keys.

Orders, eSIMs, refunds, profit and reports have no per-channel branches, so they do not change. The adapter contract tests run against every adapter.

### Price changes to Shopee and Lazada

Each channel has its own price per variation (the brief allows the website, Shopee and Lazada to differ). What must always hold is that **each channel shows the price we hold for it**; otherwise buyers pay a price we did not choose, in the worst case below cost. Profit is always worked out from what the order says the buyer paid, so it stays right either way: a wrong price shows up as a lower profit, not as a wrong number.

- The database is the to-do list: a variation whose `channelBuyerPrice` (what the channel last showed) is not its current price still needs a push.
- An admin price change pushes that listing at once, in the background. Every push is **read back**, and only what the channel really shows is stored.
- If the channel shows another price, or the call fails for now (no answer, 5xx, 429), the listing is pushed again **at once with exponential backoff** (1 s, then 2 s; 3 tries).
- A refusal (e.g. an item in a promotion) is not retried straight away, since it would be refused again. It stays different from the current price in the database, so the price sync job (every 5 minutes) pushes it again.
- One listing is never pushed twice at the same time: each push holds a PostgreSQL advisory lock on that listing, which also holds across several instances.

### Checks on a price

Every price an admin sets, and every listing in the listings check, goes through two kinds of check:

| Kind | Examples | What happens |
|---|---|---|
| **Rule**: the data would be wrong | Shopee above 7x (422), a price of 0 (400) | Refused, always. No confirmation can pass it. |
| **Warning**: allowed, but it looks like a mistake | `BELOW_COST`: the price is below cost × rate, so every sale loses money. `PRICE_INVERSION`: an option with no more data and no more days costs more than another one | Refused (409) with the list of warnings. Saved only when the request names each code in `confirmWarnings`. |

Naming codes, rather than a plain `confirm: true`, means confirming one warning never lets a different one through: confirming only `PRICE_INVERSION` still answers 409 if the price is also below cost. Only warnings about the variation being changed count, so an old warning elsewhere in the listing never blocks an unrelated change. A confirmed price is logged (`PRICE_CONFIRM`) with the codes the admin accepted. The checks live in `src/modules/catalog/grouping/price-warnings.ts`.

Refunds and orders have no warnings, only rules, because there the numbers come from the buyer, the channel or the provider rather than from a choice we make. A refund larger than the eSIM's price, a provider refund larger than its cost, a non-zero provider refund for an eSIM never issued, or the same order with different content is refused outright.

## 7. Provider integration

- **`order/create`, one call per eSIM.**
  - `channelOrderNo` is the eSIM id. `idempotencyKey` is a key stored on the eSIM **before** the call.
  - A timeout or a lost answer is retried with the **same** key, so the provider never sells twice. `subCode 5000` means "still processing" and keeps the eSIM in BUYING.
  - Only after a definite failure (for example 5044, no stock) does the retry use a **new** key.
  - `4010` (low balance) **pauses all purchases**: only the balance is checked each round, and the pause and the resume are each logged once (an alert channel such as Slack is a next step). Purchases resume in order-time order, skipping eSIMs whose buyer has since asked for a refund.
- **Webhook signature.** `md5(secret + sorted key-value pairs + secret)`, as documented, with `sign` and empty values removed and objects flattened to dot paths. The doc does not define how arrays are flattened ([provider-api › 7.5 Signature](question/provider-api.md#75-signature)). **Our rule** treats the array index as one more path segment (`data.0.iccid`). It extends the documented object rule by one step and loses no information. A wrong signature answers a non-`0000` code and changes nothing. A valid event for an unknown eSIM answers `0000` and is logged, so the provider stops resending.
- **We never pass `email` to `order/create`.** If the provider emailed the QR code itself, we could not stop delivery of an eSIM that gets refunded in the meantime. Delivery is ours: the website (email stub), Shopee `ship_order` and Lazada `DeliverDigital`. Each runs only on the conditional `READY → COMPLETE` update, which never succeeds while a refund is active.
- **Event types:** `eventType 1` (issue result) is handled. Types 4 and 5 are acknowledged and ignored, as the brief only asks for type 1.

## 8. Profit

Profit is in the order's **channel currency** (MYR). Provider amounts (USD) are converted with the exchange rate **saved on the order** when it was placed. Each converted amount is rounded once, HALF_EVEN.

```
settled order:      profit = channelPayout                      − providerCost × rate + providerRefund × rate
not settled yet:    profit = buyerTotal − buyerRefunds          − providerCost × rate + providerRefund × rate
unpaid / cancelled: no revenue
```

| Number | Where it comes from |
|---|---|
| `channelPayout` (Shopee) | `escrow_amount_after_adjustment` from `v2.payment.get_escrow_detail`: what Shopee pays us after fees and adjustments, including refunds |
| `channelPayout` (Lazada) | Sum of every line of `/finance/transaction/details/get` for the order (item price, fees, refunds) |
| `channelPayout` (website) | None. Payment is a stub, so revenue is `buyerTotal − buyerRefunds` |
| `buyerTotal`, `buyerRefund` | The channel's order and refund messages, or our own website order and refund API |
| `providerCost` | `netPrice` at the time of the order, stored on the order item. It counts **only eSIMs actually issued** (QR code received); a unit never bought costs nothing |
| `providerRefund` | Keyed in by an admin after asking the provider manually. The provider decides the amount: anything from 0 up to what it charged for that eSIM (more than the cost, or a non-zero amount for an eSIM never issued, is refused) |

Example: 3 eSIMs at 17.28 MYR (cost 2.88 USD × 4 = 11.52), one refunded in full, the provider gives back half: 51.84 − 17.28 − 34.56 + 5.76 = **5.76 MYR**. The two kept eSIMs earn 5.76 each, but the refunded one had already been bought, so it loses 11.52 − 5.76 = 5.76. `test/unit/profit/profit-calculator.spec.ts` checks 9 such cases against numbers worked out by hand (no refund, refund before purchase, full, half, nothing, not entered yet, whole order, settled). `GET /orders/:id/profit` returns the same numbers, with a per-eSIM split.

The profit is marked **pending** (`final: false`) while the order is unpaid, on hold or still buying eSIMs (the cost is not complete yet), and while any refunded eSIM still lacks its provider refund amount: `null` means "not entered yet", which is different from `0`. `npm run profit` first reads new settlements from the channels, then prints every order with the source of each number. A refund accepted after a settlement was read clears the stored payout, so the next read stores the settlement with that refund in it; until then the profit uses the buyer total minus refunds.

## 9. Report

**Profit by day × channel × destination**, with:

- orders and eSIMs sold;
- eSIMs refunded and the refund rate;
- revenue and profit;
- how many orders are still pending a provider refund.

Run it with `GET /reports/profit?from=&to=` or `npm run report -- --from <day> --to <day>`. Both dates are required and a request covers at most 92 days (any calendar quarter). The report reads one shop day at a time, so a long range never holds all its orders in memory.

**Why this report.** It answers the questions this business asks daily:

- *Which channel actually makes money after fees?* Shopee's and Lazada's cuts differ.
- *Which destination sells, and which one gets refunded?* A high refund rate on one destination usually means a network problem at the provider.

The report also:

- uses days in the shop's time zone (`REPORT_TIME_ZONE`, Asia/Kuala_Lumpur), so "yesterday" is the shop's yesterday;
- never adds amounts in different currencies together;
- shows the pending count, so numbers that may still change are visible.

## 10. Key assumptions and trade-offs

- **Sandbox boundary.** The Shopee and Lazada clients follow the platforms' documents and are tested against fakes. Not yet verified against live APIs: listing creation, Lazada's DeliverDigital path (`/order/digital/delivery`, to check in `lazada-api.client.ts`), and the `reverse_status` values. We treat `REFUND_SUCCESS`, `REFUND_PAID` and `SUCCESS` as accepted, `CANCEL_SUCCESS`, `REFUND_REJECT`, `REQUEST_REJECT` and `CLOSED` as rejected, and anything else as pending.
- **Lazada has no ratio limit**, as the brief's table says. A third-party source claims 7× (doc/06 row 1.10, not official). If it holds, the limit is one value in the channel rules.
- **Shopee allows at most 20 options per tier**, which the brief does not mention. Two Hong Kong & Macau listings have 22 day options, so the rule would split them. Not enforced yet; the channel rules file is where it goes.
- **Shopee ships a whole order at once**, once every eSIM has a final result. A cancel request (`IN_CANCEL`) is a hold, not a cancel: nothing new is bought or delivered while it holds.
- **Shopee partial refunds** without the whitelist: one refund amount, split over the units with the remainder on the last (10.00 over 3 = 3.33 + 3.33 + 3.34).
- **Website payment and email are stubs.** An order is paid when placed; delivery writes a log line with the address redacted.
- **Placeholder channel ids.** Listings are not created on the platforms, so `channelRef` values stand in for the ids the platforms would return.
- **One shop per channel, MYR everywhere, USD from the provider.** These are configuration, not columns.
- **Exactly 7.00× is allowed** (the brief says "≤ 7×"; Shopee's own wording is "cannot exceed").

## 11. Configuration

Every key is in [`.env.example`](.env.example) and validated by a Zod schema at startup. A missing or invalid value stops the app and names the key; a test checks that the file and the schema list the same keys.

| Group | Keys | Default |
|---|---|---|
| Pricing | `PRICE_MARKUP`; currencies `PROVIDER_CURRENCY`, `CHANNEL_CURRENCY_*` | 1.5; USD, MYR |
| Exchange rates | **Not env:** the `ExchangeRate` table, changed through the admin API without a restart | 1 USD = 4.00 MYR (seed) |
| Jobs | `SYNC_JOBS_ENABLED`, `CHANNEL_POLL_INTERVAL_MINUTES`, `ESIM_SYNC_INTERVAL_SECONDS`, `PRICE_SYNC_INTERVAL_SECONDS` | on, 30 min, 60 s, 300 s |
| eSIM sync | `ESIM_BUYING_QUERY_MINUTES`, `ESIM_READY_REDELIVER_MINUTES`, `ESIM_PENDING_REORDER_MINUTES`, `ESIM_RETRY_INTERVAL_MINUTES`, `ESIM_MAX_WAIT_HOURS`, `ESIM_SYNC_BATCH` | 10, 2, 2, 5, 24, 50 |
| Price sync | `PRICE_SYNC_BATCH`, `PRICE_PUSH_RETRY_BASE_MS` | 20 listings, 1 s (then 2 s) |
| Provider | `PROVIDER_BASE_URL`, `PROVIDER_ACCOUNT_ID`, `PROVIDER_SECRET`, `PROVIDER_TIMEOUT_MS`, `PROVIDER_RETRY_COUNT` | 10 s, 3 |
| Shopee | `SHOPEE_*` credentials, `SHOPEE_PUSH_DEADLINE_MS`, `SHOPEE_PARTIAL_REFUND_WHITELIST` | 2500 ms, false |
| Lazada | `LAZADA_*` credentials, `LAZADA_PULL_OVERLAP_MINUTES`, `LAZADA_STARTUP_LOOKBACK_HOURS` | 60 min, 72 h |
| Ops | `ADMIN_API_KEY`, `REQUEST_ID_SECRET`, `LOG_LEVEL`, `LOG_DIR`, `LOG_RETENTION_DAYS`, `REPORT_TIME_ZONE` | warn, logs, 14 days |

The platform limits (tiers, SKUs, price ratio) are in one file, `src/modules/channels/constants/channel-rules.ts`, with their sources.

## 12. Limitations and next steps

**Limitations**

- Real platform calls are untested: the clients have never called a live API.
- Downtime longer than 3 days (Shopee's lost-push window, Lazada's startup look-back) needs a manual backfill.
- Listings are not created on the platforms; only prices are pushed to existing items.
- Admin access is one shared key.
- The website has no payment or email.

**Next steps**

- Show the 60-day activation window to buyers. Every product has a 60-day `validityPeriod`, which is the time to activate after purchase, not the plan length. Today it is only recorded in doc/04.
- Shopee's 20-options rule and Lazada's name-length rule in the channel rules, then regroup.
- Several shops per channel: a `Shop` table, with `channelRef` unique per shop.
- Reports in each account's own currency. That needs an exchange-rate history, so a past day keeps its rate; today only the current rate is stored, and each order keeps the rate it was placed at.
- Real users and roles, and an audit of price and refund changes.
- Alerts (for example Slack) for the low-balance pause and for loss-making orders. The price check only catches a planned loss; the alert would compare each provider charge with what the channel pays.
- Ops tooling beyond the brief: an admin UI, a "needs a person" list with retry, a catalogue upload API (CSV and JSON), a health-check endpoint.
- BullMQ on Redis once several instances run the jobs at volume. Until then the database is the queue, and advisory locks keep one push per listing.
