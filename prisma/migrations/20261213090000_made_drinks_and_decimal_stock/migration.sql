-- The founder's corrections of 2026-12-10, CNC batch C.
--
-- #2 Made drinks. A drink the kitchen makes (a juice, an Affogato) is
-- marked once on the menu. It stays a Bar sale, goes on a kitchen docket
-- like food, and takes nothing from Bar stock: the kitchen records the
-- ingredients it used from Kitchen stock against the docket. Only a Bar
-- item may be marked.
ALTER TABLE "MenuItem" ADD COLUMN "made" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "MenuItem"
  ADD CONSTRAINT "MenuItem_made_check" CHECK (NOT "made" OR "department" = 'BAR');

-- #3 Decimals everywhere. Every stock quantity, at every location, takes
-- up to three decimal places (2.5 kg, 0.25 of a bag). Each column becomes
-- numeric(14, 3); every stored whole number converts exactly, and the
-- CHECKs on these columns (above zero, never zero, issued within asked,
-- received within ordered, the request's status by its packs) hold for
-- decimals unchanged. `StockItem.factor` (How Many in One) stays a whole
-- number: it is a conversion, not a quantity held.
--
-- `StockMovement` is append-only by trigger. Changing a column's type
-- rewrites the table without firing row triggers, so no movement is
-- edited: each keeps its value, now as a decimal.
ALTER TABLE "StockItem" ALTER COLUMN "minimum" TYPE DECIMAL(14,3);

ALTER TABLE "StockBalance" ALTER COLUMN "qty" DROP DEFAULT;
ALTER TABLE "StockBalance" ALTER COLUMN "qty" TYPE DECIMAL(14,3);
ALTER TABLE "StockBalance" ALTER COLUMN "qty" SET DEFAULT 0;

ALTER TABLE "StockMovement" ALTER COLUMN "qty" TYPE DECIMAL(14,3);

ALTER TABLE "KitchenMapping" ALTER COLUMN "qty" TYPE DECIMAL(14,3);

ALTER TABLE "StockRequest" ALTER COLUMN "qtyPacks" TYPE DECIMAL(14,3);
ALTER TABLE "StockRequest" ALTER COLUMN "issuedPacks" DROP DEFAULT;
ALTER TABLE "StockRequest" ALTER COLUMN "issuedPacks" TYPE DECIMAL(14,3);
ALTER TABLE "StockRequest" ALTER COLUMN "issuedPacks" SET DEFAULT 0;

ALTER TABLE "PurchaseLine" ALTER COLUMN "qtyPacks" TYPE DECIMAL(14,3);
ALTER TABLE "PurchaseLine" ALTER COLUMN "receivedPacks" DROP DEFAULT;
ALTER TABLE "PurchaseLine" ALTER COLUMN "receivedPacks" TYPE DECIMAL(14,3);
ALTER TABLE "PurchaseLine" ALTER COLUMN "receivedPacks" SET DEFAULT 0;

ALTER TABLE "WasteEntry" ALTER COLUMN "qty" TYPE DECIMAL(14,3);
