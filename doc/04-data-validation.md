# 04 · Product data checks

> Written 2026-12-15
> Subject: `provider-products.json` and `provider-products.csv` (570 provider products)
> Method: every row was checked once during the analysis (the field-by-field JSON vs CSV comparison was done only then).
> Re-check: the main findings are re-run by tests: `npx vitest run --project db test/db/catalog-import.db-spec.ts test/db/listings.db-spec.ts`. They cover C1 (total, spread, no duplicate codes), C2 (90 unlimited-data products), C3 (cost total), C5 (price-inversion warnings: 30 for Hong Kong & Macau + 1 for China) and L4 (the README China example).

## 1. What checked out

| Check                                                                                    | Result                                                                                                                                                      |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Total                                                                                    | `data.total = 570`, and `list` has 570 rows ✅                                                                                                              |
| JSON and CSV the same                                                                    | Compared field by field (name, type, price, days, validity, data, `highSpeed`, `ruleDesc`, activation type, countries): **identical**, in the same order ✅ |
| Duplicate `productCode`                                                                  | None ✅                                                                                                                                                     |
| Duplicate attribute sets (destination + type + data + days + validity + activation type) | None ✅                                                                                                                                                     |
| Prices                                                                                   | All above 0, all with 2 decimals ✅                                                                                                                         |
| Fields match the name and code                                                           | Days, validity and data all match `productName` and `productCode` (except Hong Kong & Macau "unlimited", see section 3) ✅                                  |
| README China example                                                                     | The count, price range and ratio of all 4 rows are reproduced by "cost × 4 × 1.5 = cost × 6" ✅                                                             |

The README China example, reproduced:

| Listing                     | Products | Lowest (MYR) | Highest (MYR) | Ratio |
| --------------------------- | -------- | ------------ | ------------- | ----- |
| CN Daily 1/2/3GB, 4–12 days | 24       | 17.28        | 113.88        | 6.59  |
| CN Unlimited, 3–20 days     | 11       | 54.84        | 351.00        | 6.40  |
| CN Data 1–5GB               | 18       | 7.32         | 31.44         | 4.30  |
| CN Data 10–50GB             | 24       | 43.92        | 230.40        | 5.25  |

## 2. How the data is spread

| Destination | Daily pass (DAILY_PACK) | Data plan (DATA_PACK) | Total |
| ----------- | ----------------------- | --------------------- | ----- |
| CN          | 60                      | 42                    | 102   |
| TH          | 60                      | 42                    | 102   |
| SG          | 60                      | 42                    | 102   |
| VN          | 60                      | 42                    | 102   |
| HK\|MO      | 120                     | 42                    | 162   |

Product grids:

- **Daily passes (CN/TH/SG/VN)**: 4 data tiers (1GB / 2GB / 3GB / Unlimited) × 15 day options (1–10, 12, 15, 20, 25, 30) = 60. Exactly Lazada's 60-SKU limit per listing.
- **Daily passes (HK|MO)**: 4 data tiers (1GB / 2GB / 3GB / "100GB") × 30 day options (every day from 1 to 30) = 120.
- **Data plans (every destination)**: 7 data tiers (1 / 3 / 5 / 10 / 20 / 30 / 50GB) × 6 day options (3 / 5 / 7 / 10 / 15 / 30) = 42.

Across the file:

- Every product is `AUTO_ACTIVATE` with a 60-day `validityPeriod`. So orders are only `DAILY` and `MULTIPLEMONTHS_AUTO`, and `startDate` is never needed.
- Daily passes have `dataLimited = N` (360 rows) and data plans `dataLimited = Y` (210 rows), without exception.

## 3. Anomalies and traps

| #   | Finding                                                                                                                                                                                                                                                                                              | Impact and handling                                                                                                                                                                                                           |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Hong Kong & Macau "unlimited" contradicts itself.** 30 products have a `productCode` ending in `-Unlimited`, but `productName`, `highSpeed` and `ruleDesc` all say "100GB/Day". The other 4 countries' unlimited products have no `highSpeed`, and their `ruleDesc` is "Unlimited data every day". | The spec cannot be read from `productCode`. We must choose between showing buyers "Unlimited" or the honest "100GB/day" (a fair-use cap), and write the choice in the README's assumptions.                                   |
| 2   | **Price inversion.** China 1GB data plan: 5 days costs $1.46, more than 7 days at $1.40.                                                                                                                                                                                                             | The README example "China Data Plan 1–5GB" holds exactly these two products, and the brief does not mention it. Options: drop the 5-day option, set a manual price, or flag it; the README explains the choice.               |
| 3   | **Fields the API doc defines but the data lacks**: `cardType`, `periodType`, `mccList`, `limitSpeed`, `lastModifiedTime` (missing on all 570 rows).                                                                                                                                                  | `cardType` decides whether `terminate` and usage queries work, and can only be guessed from `K7` / `ab2` in `productCode`. The database must allow these to be empty, and incremental sync cannot rely on `lastModifiedTime`. |
| 4   | `productCode` case is not consistent: China uses `unlimited` (15 rows), the others `Unlimited`.                                                                                                                                                                                                      | More proof that attributes must come from the structured fields.                                                                                                                                                              |
| 5   | **Thailand and Singapore have identical prices on all 102 products.** Other destinations differ from each other almost everywhere (China and Vietnam share only 1 price).                                                                                                                            | No effect on grouping, but worth one line in the README to show the data was really read.                                                                                                                                     |
| 6   | Hong Kong & Macau daily passes have every day from 1 to 30 (30 options); other countries have 15.                                                                                                                                                                                                    | Hong Kong & Macau need clearly more SKUs and listings, and one tier can have more than 20 options; see `05-shopee-official-rules.md`.                                                                                         |
| 7   | Hong Kong & Macau is two country codes, `HK\|MO`.                                                                                                                                                                                                                                                    | "Group by country" is defined as **group by destination** (the set in `countryCodeList`).                                                                                                                                     |
| 8   | The README says `docs/provider-api.md`, but the file is `question/provider-api.md`.                                                                                                                                                                                                                  | Minor; keep in mind when delivering.                                                                                                                                                                                          |
| 9   | **`productCode` has no fixed shape.** `A-0047-ES-AU-K7-MQ-D-1D/60D-1GB`, `A-0047-ES-AU-MQ-T-K7-30D/60D-50GB` and `A-0136-ES-AU-ab2-D-17D/60D-Unlimited` differ in where the day count, the type marker `D` and the operator codes sit. Splitting on `-` gives wrong values. We never parse it: attributes come from `productType`, `usagePeriod`, `highSpeed` and `dataTotal` (test C6). |
| 10  | **Day and data options are not a regular sequence.** China day passes are 1–10, 12, 15, 20, 25, 30; Hong Kong & Macau is every day from 1 to 30; data plans are 3, 5, 7, 10, 15, 30 days, and their tiers are 1, 3, 5, 10, 20, 30, 50GB (no 2, 4 or 15). Adding 1 to a day count, or assuming equal steps, goes wrong. Code compares only the options that exist (test L11, and L4 for the China example). |
| 11  | **`validityPeriod` is 60 on all 570 rows, and it is not the length of the plan.** The plan length is `usagePeriod` (the `1D` / `17D` in the code). The 60 days is how long the buyer has to activate the eSIM after purchase. Reading it as the plan length would sell a 1-day pass as 60 days. The code never reads it. Buyers do not see the activation window yet (README §12). |

## 4. Price spread (cost, USD)

| Destination / type | Lowest | Highest | Ratio |
| ------------------ | ------ | ------- | ----- |
| CN daily pass      | 1.10   | 87.76   | 79.8× |
| SG / TH daily pass | 0.78   | 61.42   | 78.7× |
| VN daily pass      | 1.20   | 80.34   | 67.0× |
| HK\|MO daily pass  | 1.12   | 62.06   | 55.4× |
| VN data plan       | 1.26   | 41.06   | 32.6× |
| HK\|MO data plan   | 0.86   | 27.58   | 32.1× |
| CN data plan       | 1.22   | 38.40   | 31.5× |
| SG / TH data plan  | 1.48   | 29.48   | 19.9× |

Conclusion: under Shopee's 7x price limit, no single product type of any destination fits in one listing; **it must be split by days and data**.

Daily passes, cost of 1 day vs 30 days at the same data tier:

| Destination | 1GB          | 2GB          | 3GB          | Unlimited / 100GB |
| ----------- | ------------ | ------------ | ------------ | ----------------- |
| CN          | 1.10 → 18.98 | 1.46 → 33.62 | 2.02 → 46.00 | 3.42 → 87.76      |
| HK\|MO      | 1.12 → 15.52 | 1.46 → 27.16 | 1.64 → 37.50 | 2.68 → 62.06      |
| SG/TH       | 0.78 → 16.70 | 1.48 → 28.26 | 1.56 → 39.30 | 2.70 → 61.42      |
| VN          | 1.20 → 20.84 | 1.76 → 37.90 | 2.40 → 51.16 | 4.42 → 80.34      |

Data plan prices barely depend on days (for example Hong Kong 1GB goes only from $0.86 for 3 days to $1.30 for 30); they are driven by data.
