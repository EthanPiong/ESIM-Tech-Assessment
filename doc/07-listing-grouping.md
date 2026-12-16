# 07 · Listing grouping: reasoning and alternatives

The grouping rules and the result table are in [README §3](../README.md#3-listing-grouping). The generated listings are in [`LISTINGS.md`](../LISTINGS.md). This file holds the worked examples, the arithmetic behind them, and the alternatives we rejected.

## 1. Results by channel

### Shopee

Shopee caps a listing at 7× between its highest and lowest price. China's day passes run from 6.60 to 526.56 MYR, a ratio of 79.8. Since ln 79.8 / ln 7 ≈ 2.25, at least 3 listings are needed for that grid alone. The search finds the smallest set that keeps every product:

- CN, TH, SG and VN day passes: 3 GB-tier listings plus 2 Unlimited listings each;
- data plans: 2 listings each (1–5GB and 10–50GB);
- Hong Kong & Macau day passes: 4 listings.

Two of China's listings match the brief's example exactly: *Data Plan 1–5GB, 3–30 Days* (18 SKUs, 7.32–31.44) and *Data Plan 10–50GB, 3–30 Days* (24 SKUs, 43.92–230.40). Test L4 rebuilds all four example listings from our prices and gets the same SKU counts and ranges.

For the day passes we cut 1–4 / 5–9 / 10–30 days instead of the example's 4–12, because the example leaves 1–3 and 15–30 days to be placed elsewhere.

### Lazada

Lazada has no ratio limit in the brief, so the only limit is 60 SKUs. Each 4 × 15 day-pass grid (60 SKUs) and each 6 × 7 data-plan grid (42 SKUs) fits in one listing. Hong Kong & Macau day passes (4 × 30 = 120) need two listings: 1GB/2GB and 3GB/100GB.

The brief's table is the only source for this, and one third-party integrator quotes a 7× Lazada error (doc/06 row 1.10, not official). If that holds, the ratio limit is one value in the channel rules, and Lazada is split like Shopee.

### Website

No limits. One listing per destination × type, all 570 products.

### Discards

Nothing is discarded on any channel. The code can discard products (a product that only fits a 1-day-option listing would be dropped, with a reason), but this catalogue never needs it.

## 2. Alternatives considered and rejected

- **Non-rectangular listings** (a tier matrix with holes). They could cut the listing count, but we found no platform rule saying a model may be missing from the matrix (doc/05 §1.9). Full rectangles are always valid.
- **Greedy splitting by price.** It is simple, but it gives no guarantee of the fewest listings, and the results change with input order.
- **Grouping across destinations by price band.** This breaks "by country and type" and makes listing names meaningless to buyers.
- **Dropping the most expensive products to save listings.** This loses sales of products we can list legally.
- **Hong Kong & Macau "100GB/Day" as Unlimited** (the provider's code calls it unlimited). We show "100GB/Day" because it has a cap, and calling it unlimited would mislead buyers. On Shopee, grouping it with 3GB needs 4 listings, against 5 when kept apart, so objective 2 puts them together.

## 3. Data anomalies

The anomalies themselves, with their evidence, are in [doc/04 §3](04-data-validation.md).
