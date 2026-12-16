# 01 · Project: structure and how the modules work together

> Written 2026-12-16. Read this first if you are new to the project. It covers where the code lives, why it is split this way, how the modules call each other, and how each business flow runs.
> How each requirement of the brief is met is in the root `README.md`. The tables and the reason for every column are in [02 Data model](02-data-model.md).

## 1. Where to look

| To find                                                                | Look at                                                                                                                |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| The brief's requirements, design choices, how to start                 | `README.md`                                                                                                            |
| Tables, columns, constraints                                           | [02-data-model.md](02-data-model.md), [02-erd.html](02-erd.html)                                                       |
| What we handle beyond the brief: duplicates, data accuracy, validation | [03-data-correctness.md](03-data-correctness.md)                                                                       |
| Problems found in the product data                                     | [04-data-validation.md](04-data-validation.md)                                                                         |
| Shopee and Lazada rules, with screenshots                              | [05-shopee-official-rules.md](05-shopee-official-rules.md), [06-lazada-official-rules.md](06-lazada-official-rules.md) |
| The grouping result (listings per channel)                             | `LISTINGS.md` in the root (made by `npm run listings`)                                                                 |
| Why the listings are grouped this way, and what was rejected           | [07-listing-grouping.md](07-listing-grouping.md)                                                                       |
| Whether a flow really runs as described                                | `test/scenarios/*.scenario.ts` (they print each step)                                                                  |

## 2. Folders

```
src/
  main.ts, app.module.ts   Entry point; AppModule wires the modules below
  config/                  Zod schema of the env vars: a missing or bad key stops startup and names the key
  prisma/                  PrismaService and the transaction helper (TransactionRunner)
  common/                  Shared pieces with no business logic
    money/                 Decimal amounts, rounding to the currency's decimals (HALF_EVEN), splitting by weight
    http/                  JSON HTTP client, rate limiter, "temporary failure" check (network, 5xx, 429)
    async/                 Exponential backoff, deadlines
    locks/                 PostgreSQL advisory locks: one runner at a time across processes
    jobs/                  Job scheduler (a requestId per round; a failed round never stops the next)
    background/            Work done after the answer is sent; waited for on shutdown
    context/ logger/       requestId and other ids + pino logs (JSON, one file per day, in logs/)
    filters/ guards/       Global error format; the x-admin-key check on admin endpoints
  integrations/            Clients for third-party APIs: how to call them, no business logic
    provider/              eSIM provider: order, query, balance, webhook signature
    shopee/ lazada/        Platform Open APIs: signatures, requests, response types
  modules/                 Business modules; each is a controller (if any) + services + repository
    catalog/               Product import, grouping into listings, checks before a price change
    pricing/               Exchange rates, buyer price, pushing prices to Shopee and Lazada
    channels/              One adapter per channel that hides the channel's differences
    channel-events/        Platform pushes and polling: events are handed to orders or refunds
    orders/                Order intake (one entry for all three channels) and the website order API
    esim/                  Buying from the provider, provider webhooks, delivery, the sync job
    refunds/               Recording refunds, voiding eSIMs, entering the provider refund
    profit/                Profit per order, channel payouts, the daily report
  webhooks/                URLs third parties call: they only receive and check signatures; work goes to modules/
    provider/              POST /webhooks/provider
    channels/              POST /webhooks/channels/:channel
  cli/                     npm run scripts: seed, listings, poll, sweep, push-prices, profit, report
  generated/prisma/        Made by npm run db:generate; never edited by hand, not in git
prisma/                    schema.prisma and migrations (CHECK constraints written by hand in the SQL)
test/                      See section 9
```

Why it is split this way:

- **modules, integrations and webhooks are apart.** `integrations` is "we call a third party", `webhooks` is "a third party calls us", and `modules` is our own business. A new provider or platform changes the first two and an adapter in `channels/`; the business flows stay as they are.
- **Inside a module.** The controller takes parameters and returns results. Services hold the flow and the transactions. The repository only reads and writes the database. `helpers/` holds pure functions (no database, no API calls), which are the easiest to test. Grouping, profit and order-status summaries are pure functions.
- **A channel's differences stay in its adapter.** No table or column is specific to Shopee or Lazada; `test/rules/schema-rules.spec.ts` checks this.

## 3. Module dependencies

An arrow means "calls". There are no cycles: orders does not know refunds, and refunds voids and resumes eSIMs through the esim module. `test/rules/architecture.spec.ts` checks these boundaries (for example, a controller may not use a repository).

```mermaid
flowchart LR
  subgraph inbound["Third parties call us"]
    WH[webhooks]
  end
  subgraph business["Business modules"]
    CE[channel-events]
    OR[orders]
    RF[refunds]
    ES[esim]
    CA[catalog]
    PR[pricing]
    PF[profit]
    CH[channels<br/>adapters]
  end
  subgraph outbound["We call third parties"]
    PV[integrations/provider]
    SL[integrations/shopee + lazada]
  end
  WH --> CE
  WH --> ES
  CE --> OR
  CE --> RF
  CE --> CH
  OR --> ES
  OR --> PR
  RF --> ES
  CA --> PR
  PR --> CH
  PF --> CH
  ES --> CH
  ES --> PV
  CH --> SL
```

## 4. Main flows

### 4.1 Product import and grouping (`npm run seed`, `npm run listings`)

```mermaid
flowchart LR
  A[question/provider-products.json] --> B[CatalogImportService<br/>checks every row, writes Product]
  B --> C[ListingService.generateAll]
  C --> D[listing-planner<br/>groups by destination + type,<br/>cuts rectangular listings]
  D --> E[writes Listing / Variation]
  E --> F[listing-checker<br/>reads the stored result back<br/>and checks the channel rules again]
```

- Grouping is pure functions in `modules/catalog/grouping/`. `rectangle-partition.ts` cuts rectangles on the "data × days" grid; `listing-planner.ts` applies the channel rules (max SKUs, the 7x price ratio, at least 2 day options).
- `listing-checker.ts` is written apart from the planner on purpose: it does not trust the planner and checks what is stored in the database. `npm run listings` exits non-zero on a violation and writes `LISTINGS.md`.
- `price-warnings.ts` finds prices that break no rule but need a person to confirm them (below cost, fewer days costing more).

### 4.2 Price changes and pushes

```mermaid
sequenceDiagram
  participant Admin
  participant PA as PriceAdminService
  participant PS as PriceSyncService
  participant CH as Shopee / Lazada adapter
  Admin->>PA: PUT /admin/variations/:id/price
  PA->>PA: breaks a channel rule (e.g. over 7x) → 422, cannot be confirmed<br/>warning not named in confirmWarnings → 409
  PA-->>Admin: 200 (saved)
  PA-)PS: syncListing in the background
  PS->>PS: one advisory lock per listing
  loop up to 3 attempts, exponential backoff
    PS->>CH: pushPrices (Lazada: at most 20 SKUs per request)
    PS->>CH: readPrices and compare
  end
  Note over PS: temporary failure: retry now, refusal: next round,<br/>read-back differs: next round pushes again
```

- Changing an exchange rate (`PUT /admin/exchange-rates`) reprices every channel and pushes a full round in the background.
- `PriceSyncJob` pushes listings that still differ every 5 minutes (`PRICE_SYNC_INTERVAL_SECONDS`).

### 4.3 Orders: three entries, one intake

```mermaid
flowchart LR
  W[Website<br/>POST /api/request-id<br/>POST /orders] --> WS[WebsiteOrderService<br/>checks requestId, prices the items]
  P[Platform push<br/>/webhooks/channels/:channel] --> PS[ChannelPushService<br/>checks the signature, answers when the platform needs it]
  L[Polling<br/>ChannelPollJob / npm run poll] --> PO[ChannelPollService<br/>fetchMissed]
  PS --> EV[ChannelEventService<br/>reads the full order / refund through the adapter]
  PO --> EV
  WS --> IN[OrderIntakeService.receive]
  EV --> IN
  EV --> RF[RefundsService.record]
  IN --> BUY[EsimPurchaseService.buyOrder in the background]
```

- `(channel, channelRef)` is unique: the same push twice, or many clicks on the website button, make one order. The same website requestId with other content is 409.
- The adapter decides when to answer a push: Shopee stores first and then answers (an answered push is never resent); Lazada answers first (within 500 ms).
- The adapter first translates platform states into our four: `UNPAID`, `PAID`, `CANCEL_REQUEST` (Shopee `IN_CANCEL`) and `CANCELLED`.

### 4.4 Buying, issuing and delivering

```mermaid
sequenceDiagram
  participant ES as EsimPurchaseService
  participant PV as Provider
  participant WH as ProviderWebhookService
  participant DL as EsimDeliveryService
  participant CH as Channel adapter
  ES->>ES: claimForPurchase: PENDING → BUYING<br/>(only if the order is paid and the eSIM has no refund)
  ES->>PV: order/create (one idempotencyKey per eSIM)
  PV-->>WH: webhook (handled only with a valid signature)
  WH->>WH: saveIssued: stores the QR code, BUYING → READY
  WH-)DL: deliver in the background
  DL->>DL: claimForDelivery: READY → COMPLETE<br/>(no refund, order not on hold)
  DL->>CH: deliver (website email / Lazada DeliverDigital / Shopee chat)
  DL->>DL: summarizes the order status again
  DL->>CH: order done → Shopee ship_order (sent once, saves channelShipTime)
```

- Each eSIM is ordered from the provider on its own. A timeout retries with the **same** key, so the provider never charges twice. After a definite failure (5044 and similar), it orders again 5 minutes later with a new key.
- Low balance (4010) pauses all buying. Buying resumes only when the balance covers every waiting eSIM (refunded ones left out), in order time.
- Every status change is a conditional UPDATE (for example `WHERE status = 'READY'`). A repeated webhook, or two processes at once, succeed only once.

### 4.5 The sync job: repairing lost webhooks and failed calls

`EsimSyncJob` runs a round every 60 seconds (`npm run sweep` runs one by hand) and handles at most 50 eSIMs per round, in this order:

| Step    | Looks for                                                         | Does                                                                                                       |
| ------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Timeout | No eSIM 24 hours after the order (unpaid orders excluded)         | Marks it `FAILURE` / `TIMEOUT` for a person to handle                                                      |
| Resume  | Buying paused for low balance                                     | Checks the balance once; if enough, resumes and buys in order                                              |
| 1       | `BUYING` with no webhook for 10 minutes                           | Asks the provider: issued → handled as the webhook; unknown to the provider → sent again with the same key |
| 1b      | Voided (cancelled or refunded) while being bought, no QR code yet | Asks the provider: if issued, stores the QR code and the cost; never delivers or orders again              |
| 2       | `READY` and not delivered for 2 minutes                           | Delivers again                                                                                             |
| 3       | `PENDING` and not ordered for 2 minutes                           | Orders                                                                                                     |
| 4       | Retryable failure older than 5 minutes                            | Orders again with a new key                                                                                |
| 6       | Order done but not shipped on its channel                         | Calls `ship_order` again                                                                                   |

Steps 2, 3 and 4 skip orders that are unpaid or have an open Shopee cancel request. Step 1 does not, because an eSIM already being bought must still get its QR code and cost recorded.

### 4.6 Refunds

- Platform refunds arrive by push or poll; website refunds come from `POST /orders/:orderRef/refunds`. All go to `RefundsService.record`, and the same refund twice counts once.
- A refund by units takes the undelivered eSIMs first (the sort in `refunds.repository.ts`).
- Refund `PENDING`: those eSIMs are neither bought nor delivered. `REJECT`: they resume buying or delivery. `ACCEPT`: the eSIMs become `VOID` and their QR code is no longer shown; the order's stored payout is cleared so it is read again.
- What the provider credits back is entered by a person after asking the provider (`PUT /admin/refund-items/:id/provider-refund`). `null` means not entered yet, which is not the same as `0`.

### 4.7 Profit and the report

- `ProfitService.refreshPayouts` (run first by `npm run profit`) reads the payout from each platform (Shopee escrow, the sum of Lazada finance lines) into `Order.channelPayout`.
- The pure function `profit-calculator.ts` works out each order's profit: the channel payout if settled, otherwise what the buyer paid minus buyer refunds; then minus the cost and plus the provider refund. Cost counts only eSIMs that were issued, at the exchange rate stored on the order.
- `final: false` means the number can still change: the order is unpaid or on hold, eSIMs are still being bought, or a refunded eSIM has no provider refund entered yet.
- The report `GET /reports/profit?from=&to=` (both required, at most 92 days, read one day at a time) sums by day (in the shop's time zone, `REPORT_TIME_ZONE`) × channel × destination. Different currencies are never added together.

## 5. Order and eSIM status

```mermaid
stateDiagram-v2
  direction LR
  state "eSIM (Esim)" as esim {
    [*] --> PENDING
    PENDING --> BUYING: order
    BUYING --> READY: QR code received
    READY --> COMPLETE: delivered
    BUYING --> FAILURE: provider failure, or 24-hour TIMEOUT
    PENDING --> FAILURE: 24-hour TIMEOUT
    FAILURE --> PENDING: retryable, new key
    PENDING --> VOID: refund accepted / order cancelled
    BUYING --> VOID
    READY --> VOID
  }
```

An order's status is summarized from all its eSIMs (`esim/helpers/order-status.ts`):

| Order status | Meaning                                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------------------------ |
| `PENDING`    | Cannot be fulfilled yet: unpaid, or a Shopee cancel request is open. Nothing is bought, delivered or shipped |
| `PROCESSING` | Paid, some eSIMs still on the way (including failures that will be retried)                                  |
| `COMPLETE`   | Every eSIM delivered or refunded                                                                             |
| `PARTIAL`    | Some delivered, some failed for good                                                                         |
| `FAILURE`    | All failed for good                                                                                          |
| `VOID`       | Order cancelled, or fully refunded                                                                           |

## 6. Background jobs

| Job              | Interval (setting)                       | By hand               | Does                                                  |
| ---------------- | ---------------------------------------- | --------------------- | ----------------------------------------------------- |
| `EsimSyncJob`    | 60 s (`ESIM_SYNC_INTERVAL_SECONDS`)      | `npm run sweep`       | Section 4.5                                           |
| `PriceSyncJob`   | 5 min (`PRICE_SYNC_INTERVAL_SECONDS`)    | `npm run push-prices` | Pushes prices that still differ                       |
| `ChannelPollJob` | 30 min (`CHANNEL_POLL_INTERVAL_MINUTES`) | `npm run poll`        | Fetches orders and refunds the pushes may have missed |

- All three run inside the service process. An advisory lock lets only one instance run each job; every round gets its own requestId.
- `SYNC_JOBS_ENABLED=false` turns them all off (tests and npm scripts do this).
- `npm run poll` and `npm run push-prices` call the real Shopee and Lazada APIs. Do not run them without real accounts.

## 7. Channel adapters

`modules/channels/interfaces/channel-adapter.interface.ts` defines what a channel can do. A method a channel does not implement is one it does not need:

| Method                                                 |    Website     |    Shopee     | Lazada |
| ------------------------------------------------------ | :------------: | :-----------: | :----: |
| `parsePush`: check the signature and read a push       |                |       ✓       |   ✓    |
| `fetchMissed`: poll for missed events                  |                |       ✓       |   ✓    |
| `getOrder` / `getRefund`: read the full order / refund |                |       ✓       |   ✓    |
| `getPayout`: what the channel settles                  |                |       ✓       |   ✓    |
| `pushPrices` / `readPrices`: push and read back prices |                |       ✓       |   ✓    |
| `deliver`: hand one eSIM to the buyer                  | ✓ (email stub) | ✓ (chat stub) |   ✓    |
| `completeOrder`: ship the order once it is done        |                |       ✓       |        |

Adding a platform:

1. Add a value to the `Channel` enum and generate a migration.
2. Write its grouping rules in `channel-rules.ts`.
3. Write an adapter with the methods it needs from the table above.
4. Register it in `channels.module.ts`.

The order, refund and profit flows do not change.

## 8. Cross-cutting pieces

- **requestId and logs.** Every request and every job round has a requestId, kept in AsyncLocalStorage and added to every log line (with orderId, esimId and so on). To follow one order: `grep <orderId> logs/*.log`. Logs never hold secrets, tokens or buyer details.
- **Error format.** A global filter shapes every error. 4xx keeps its details (for example `violations`, `warnings`); 5xx never returns internal details to the caller.
- **Admin endpoints.** `/admin/*`, refunds, profit and the report need `x-admin-key`. Webhooks do not use the admin key; they check the sender's signature.
- **Money.** Always Decimal; `numeric` in the database; no floating point. Every amount has a currency column next to it. When an amount is split by weight, the last share takes the remainder, so the parts always add up.

## 9. Tests

| Folder                | Vitest project | Tests                                                                                                               | Database |
| --------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------- | -------- |
| `test/unit/<module>/` | unit           | Pure functions: grouping, prices, money, signatures, profit, order status                                           | No       |
| `test/rules/`         | unit           | Rules read from the source and schema: module boundaries, naming, amount columns, `.env.example` matches the schema | No       |
| `test/integration/`   | unit           | Logs are really written to files                                                                                    | No       |
| `test/db/`            | db             | Database constraints, repository SQL, stored listings pass the checks                                               | Yes      |
| `test/*.e2e-spec.ts`  | e2e            | The whole service over HTTP with a fake provider, Shopee and Lazada                                                 | Yes      |
| `test/scenarios/`     | scenario       | The brief's scenarios, printed step by step                                                                         | Yes      |
| `test/support/`       | —              | The fakes and helpers for orders and refunds                                                                        | —        |

- Tests that need a database use `esim_test`; migrations run on it before the tests start.
- The ids before test names (starting with O, R, P, L, T) match the "Scenario → test" table in the README.

## 10. Common commands

```bash
npm run db:up          # PostgreSQL in Docker (port 5433)
npm run db:migrate     # run migrations
npm run seed           # import products and the exchange rate, build listings
npm run start:dev      # start the service
npm test               # all tests
npm run typecheck      # type check
npm run lint           # oxlint
npm run listings       # check listings, write LISTINGS.md
npm run profit         # read payouts, print profit per order
npm run report -- --from 2026-12-01 --to 2026-12-31
npm run scenarios      # run the scenarios and print each step
```

Changing the database:

1. Edit `prisma/schema.prisma`.
2. `npx prisma migrate dev --name <name> --create-only`.
3. If needed, add CHECK constraints or fill old rows by hand in the generated SQL.
4. `npx prisma migrate dev`.
5. Update [02 Data model](02-data-model.md).

Never edit a migration that has already been applied.
