-- Saved stock counts (the founder's new fixes of 2026-12-29).
--
-- Save Count used to correct the balances at once. It now keeps the count,
-- each item with what the system held at that moment and what was counted,
-- and moves nothing. A manager's Accept Changes applies the differences and
-- locks the count.

CREATE SEQUENCE "stock_count_no_seq" AS bigint START WITH 1 NO CYCLE; -- SC-000001

CREATE TYPE "StockCountStatus" AS ENUM ('WAITING', 'ACCEPTED');

CREATE TABLE "StockCount" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "number" TEXT NOT NULL,
    "location" "StockLocation" NOT NULL,
    "status" "StockCountStatus" NOT NULL DEFAULT 'WAITING',
    "note" TEXT NOT NULL DEFAULT '',
    "createdById" TEXT NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "acceptedById" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "StockCount_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "StockCountLine" (
    "id" TEXT NOT NULL,
    "stockCountId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "stockItemId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "measure" TEXT NOT NULL,
    "recorded" DECIMAL(14,3) NOT NULL,
    "counted" DECIMAL(14,3) NOT NULL,

    CONSTRAINT "StockCountLine_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "StockCount_number_key" ON "StockCount"("number");
CREATE INDEX "StockCount_location_createdAt_idx" ON "StockCount"("location", "createdAt");
CREATE INDEX "StockCount_createdAt_idx" ON "StockCount"("createdAt");
CREATE UNIQUE INDEX "StockCountLine_stockCountId_stockItemId_key" ON "StockCountLine"("stockCountId", "stockItemId");
CREATE UNIQUE INDEX "StockCountLine_stockCountId_position_key" ON "StockCountLine"("stockCountId", "position");
CREATE INDEX "StockCountLine_stockItemId_idx" ON "StockCountLine"("stockItemId");

ALTER TABLE "StockCount" ADD CONSTRAINT "StockCount_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "Staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockCount" ADD CONSTRAINT "StockCount_acceptedById_fkey" FOREIGN KEY ("acceptedById") REFERENCES "Staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockCountLine" ADD CONSTRAINT "StockCountLine_stockCountId_fkey" FOREIGN KEY ("stockCountId") REFERENCES "StockCount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StockCountLine" ADD CONSTRAINT "StockCountLine_stockItemId_fkey" FOREIGN KEY ("stockItemId") REFERENCES "StockItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- An accepted count names who accepted it and when; a waiting one names neither.
ALTER TABLE "StockCount"
  ADD CONSTRAINT "StockCount_accepted_check" CHECK (
    ("status" = 'ACCEPTED') = ("acceptedAt" IS NOT NULL)
    AND ("status" = 'ACCEPTED') = ("acceptedById" IS NOT NULL)
  );

-- What was counted is zero or more. What the system held may be below zero,
-- at the Bar only (a paid web order for drinks it did not hold).
ALTER TABLE "StockCountLine"
  ADD CONSTRAINT "StockCountLine_counted_check" CHECK ("counted" >= 0);
