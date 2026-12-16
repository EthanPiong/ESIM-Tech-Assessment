-- CreateEnum
CREATE TYPE "channel" AS ENUM ('WEBSITE', 'SHOPEE', 'LAZADA');

-- CreateEnum
CREATE TYPE "product_type" AS ENUM ('DAILY_PACK', 'DATA_PACK');

-- CreateEnum
CREATE TYPE "order_status" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETE', 'PARTIAL', 'FAILURE', 'VOID');

-- CreateEnum
CREATE TYPE "esim_status" AS ENUM ('PENDING', 'BUYING', 'READY', 'COMPLETE', 'FAILURE', 'VOID');

-- CreateEnum
CREATE TYPE "refund_status" AS ENUM ('PENDING', 'ACCEPT', 'REJECT');

-- CreateTable
CREATE TABLE "exchange_rate" (
    "id" UUID NOT NULL,
    "from_currency" CHAR(3) NOT NULL,
    "to_currency" CHAR(3) NOT NULL,
    "rate" DECIMAL(18,8) NOT NULL,
    "update_time" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "exchange_rate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product" (
    "id" UUID NOT NULL,
    "code" VARCHAR(100) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "type" "product_type" NOT NULL,
    "destination" VARCHAR(10) NOT NULL,
    "data_gb" INTEGER,
    "days" INTEGER NOT NULL,
    "provider_cost" DECIMAL(14,4) NOT NULL,
    "provider_currency" CHAR(3) NOT NULL,

    CONSTRAINT "product_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "listing" (
    "id" UUID NOT NULL,
    "channel" "channel" NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "channel_currency" CHAR(3) NOT NULL,
    "channel_ref" VARCHAR(50),

    CONSTRAINT "listing_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "variation" (
    "id" UUID NOT NULL,
    "listing_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "manual_buyer_price" DECIMAL(14,4),
    "channel_ref" VARCHAR(50),
    "channel_buyer_price" DECIMAL(14,4),

    CONSTRAINT "variation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order" (
    "id" UUID NOT NULL,
    "channel" "channel" NOT NULL,
    "channel_ref" VARCHAR(80) NOT NULL,
    "request_hash" CHAR(64),
    "status" "order_status" NOT NULL,
    "failure_reason" VARCHAR(255),
    "email" VARCHAR(255),
    "channel_currency" CHAR(3) NOT NULL,
    "buyer_total" DECIMAL(14,4) NOT NULL,
    "channel_payout" DECIMAL(14,4),
    "provider_currency" CHAR(3) NOT NULL,
    "exchange_rate" DECIMAL(18,8) NOT NULL,
    "order_time" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "order_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_item" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "channel_ref" VARCHAR(80) NOT NULL,
    "variation_id" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "buyer_price" DECIMAL(14,4) NOT NULL,
    "provider_cost" DECIMAL(14,4) NOT NULL,

    CONSTRAINT "order_item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "esim" (
    "id" UUID NOT NULL,
    "order_item_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "status" "esim_status" NOT NULL,
    "provider_key" VARCHAR(64) NOT NULL,
    "provider_ref" VARCHAR(40),
    "qr_code" TEXT,
    "failure_reason" VARCHAR(40),
    "update_time" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "esim_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refund" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "channel_ref" VARCHAR(80) NOT NULL,
    "status" "refund_status" NOT NULL,

    CONSTRAINT "refund_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refund_item" (
    "id" UUID NOT NULL,
    "refund_id" UUID NOT NULL,
    "esim_id" UUID NOT NULL,
    "active" BOOLEAN NOT NULL,
    "buyer_refund" DECIMAL(14,4) NOT NULL,
    "provider_refund" DECIMAL(14,4),

    CONSTRAINT "refund_item_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "exchange_rate_from_currency_to_currency_key" ON "exchange_rate"("from_currency", "to_currency");

-- CreateIndex
CREATE UNIQUE INDEX "product_code_key" ON "product"("code");

-- CreateIndex
CREATE UNIQUE INDEX "listing_channel_name_key" ON "listing"("channel", "name");

-- CreateIndex
CREATE INDEX "variation_product_id_idx" ON "variation"("product_id");

-- CreateIndex
CREATE UNIQUE INDEX "variation_listing_id_product_id_key" ON "variation"("listing_id", "product_id");

-- CreateIndex
CREATE INDEX "order_order_time_idx" ON "order"("order_time");

-- CreateIndex
CREATE UNIQUE INDEX "order_channel_channel_ref_key" ON "order"("channel", "channel_ref");

-- CreateIndex
CREATE INDEX "order_item_variation_id_idx" ON "order_item"("variation_id");

-- CreateIndex
CREATE UNIQUE INDEX "order_item_order_id_channel_ref_key" ON "order_item"("order_id", "channel_ref");

-- CreateIndex
CREATE UNIQUE INDEX "esim_provider_key_key" ON "esim"("provider_key");

-- CreateIndex
CREATE UNIQUE INDEX "esim_provider_ref_key" ON "esim"("provider_ref");

-- CreateIndex
CREATE INDEX "esim_status_update_time_idx" ON "esim"("status", "update_time");

-- CreateIndex
CREATE UNIQUE INDEX "esim_order_item_id_seq_key" ON "esim"("order_item_id", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "refund_order_id_channel_ref_key" ON "refund"("order_id", "channel_ref");

-- CreateIndex
CREATE INDEX "refund_item_esim_id_idx" ON "refund_item"("esim_id");

-- CreateIndex
CREATE UNIQUE INDEX "refund_item_refund_id_esim_id_key" ON "refund_item"("refund_id", "esim_id");

-- AddForeignKey
ALTER TABLE "variation" ADD CONSTRAINT "variation_listing_id_fkey" FOREIGN KEY ("listing_id") REFERENCES "listing"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "variation" ADD CONSTRAINT "variation_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_item" ADD CONSTRAINT "order_item_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_item" ADD CONSTRAINT "order_item_variation_id_fkey" FOREIGN KEY ("variation_id") REFERENCES "variation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "esim" ADD CONSTRAINT "esim_order_item_id_fkey" FOREIGN KEY ("order_item_id") REFERENCES "order_item"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refund" ADD CONSTRAINT "refund_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refund_item" ADD CONSTRAINT "refund_item_refund_id_fkey" FOREIGN KEY ("refund_id") REFERENCES "refund"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refund_item" ADD CONSTRAINT "refund_item_esim_id_fkey" FOREIGN KEY ("esim_id") REFERENCES "esim"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Constraints Prisma cannot express (doc/07-data-model.md section 6)
-- ---------------------------------------------------------------------------

-- At most one active refund per eSIM
CREATE UNIQUE INDEX "refund_item_one_active" ON "refund_item" ("esim_id") WHERE "active";

-- Currency codes are 3 upper-case letters; whether the code is in ISO 4217
-- and has a rate is checked by the application
ALTER TABLE "product"       ADD CONSTRAINT "product_currency"       CHECK ("provider_currency" ~ '^[A-Z]{3}$');
ALTER TABLE "listing"       ADD CONSTRAINT "listing_currency"       CHECK ("channel_currency" ~ '^[A-Z]{3}$');
ALTER TABLE "order"         ADD CONSTRAINT "order_currency"         CHECK ("channel_currency" ~ '^[A-Z]{3}$' AND "provider_currency" ~ '^[A-Z]{3}$');
ALTER TABLE "exchange_rate" ADD CONSTRAINT "exchange_rate_currency" CHECK ("from_currency" ~ '^[A-Z]{3}$' AND "to_currency" ~ '^[A-Z]{3}$');

-- Exchange rates
ALTER TABLE "exchange_rate" ADD CONSTRAINT "exchange_rate_rate"  CHECK ("rate" > 0);
ALTER TABLE "exchange_rate" ADD CONSTRAINT "exchange_rate_pair"  CHECK ("from_currency" <> "to_currency");
ALTER TABLE "order"         ADD CONSTRAINT "order_exchange_rate" CHECK ("exchange_rate" > 0);

-- Basic amount and quantity checks
ALTER TABLE "product"     ADD CONSTRAINT "product_provider_cost"       CHECK ("provider_cost" > 0);
ALTER TABLE "variation"   ADD CONSTRAINT "variation_manual_price"      CHECK ("manual_buyer_price" IS NULL OR "manual_buyer_price" > 0);
ALTER TABLE "order_item"  ADD CONSTRAINT "order_item_quantity"         CHECK ("quantity" >= 1);
ALTER TABLE "refund_item" ADD CONSTRAINT "refund_item_buyer_refund"    CHECK ("buyer_refund" >= 0);
ALTER TABLE "refund_item" ADD CONSTRAINT "refund_item_provider_refund" CHECK ("provider_refund" IS NULL OR "provider_refund" >= 0);
