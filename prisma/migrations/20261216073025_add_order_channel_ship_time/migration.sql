-- AlterTable
ALTER TABLE "order" ADD COLUMN     "channel_ship_time" TIMESTAMPTZ(3);

-- Orders that were already done were shipped on their channel by the old code
-- (it called ship_order when the order became COMPLETE or PARTIAL), so they are
-- not shipped again by the sweep.
UPDATE "order" SET "channel_ship_time" = "order_time" WHERE "status" IN ('COMPLETE', 'PARTIAL');
