-- The founder's new fixes of 2026-12-28 (tayxcnc_new_fixes.docx): recipes by
-- the option chosen, kitchen stock returned by a cancellation, bookings that
-- hold their table from 30 minutes before, and the new seating layout. The
-- image live before this release runs beside it: the new column has a
-- default and no old column changes.

-- ## Recipes follow the option chosen
--
-- `option` is '' for what every serving of the dish uses, or one of its
-- choices for what only that choice adds. Every recipe saved so far is ''.
ALTER TABLE "KitchenMapping" ADD COLUMN "option" TEXT NOT NULL DEFAULT '';

DROP INDEX "KitchenMapping_menuItemId_stockItemId_key";

CREATE UNIQUE INDEX "KitchenMapping_menuItemId_option_stockItemId_key"
  ON "KitchenMapping"("menuItemId", "option", "stockItemId");

-- ## Kitchen stock put back by a cancelled order or a voided item
ALTER TYPE "StockMovementType" ADD VALUE 'KITCHEN_RETURN' AFTER 'KITCHEN_CORRECTION';

-- ## A booking holds its table from 30 minutes before its time
--
-- It was 3 hours before another booking's time. The rule now depends on
-- which booking came first (a table booked for 19:00 takes an 18:00 booking,
-- and one booked for 18:00 refuses 19:00), which a constraint cannot say:
-- the API decides under the table's lock. The constraint keeps the part
-- that holds either way round, that no two bookings of a table are within 30
-- minutes. Every booking that passed the old constraint passes this one.
-- `BOOKING_LEAD_MINUTES` in src/reception/reservation-rules.ts is the same 30.
ALTER TABLE "Reservation" DROP CONSTRAINT "Reservation_tableId_window_excl";

ALTER TABLE "Reservation"
  ADD CONSTRAINT "Reservation_tableId_window_excl"
  EXCLUDE USING gist (
    "tableId" WITH =,
    tsrange(
      "businessDate" + "startMinutes" * interval '1 minute',
      "businessDate" + ("startMinutes" + 30) * interval '1 minute'
    ) WITH &&
  )
  WHERE ("status" IN ('CONFIRMED', 'CHECKED_IN'));

-- ## The seating layout (the_diner_seating_layout, the_lounge_seating_layout)
--
-- Diner: three booths and three dining tables of 4, window table 2 of 4 and
-- window table 1 of 2, and counter seats 1 to 6. Lounge: four sofa settings
-- of 4 and four lounge tables of 2. Booth 4, sofa setting 5 and lounge table
-- 5 are no longer on the floor: they are switched off, never deleted,
-- because past bills and bookings name them. A booking already made for one
-- of them stays in Reception's list, to be moved by hand.
UPDATE "DiningTable" t
SET "capacity" = layout."capacity",
    "active" = true,
    "updatedAt" = now() AT TIME ZONE 'UTC'
FROM "Venue" v,
  (VALUES
    ('dining', 'B1', 4), ('dining', 'B2', 4), ('dining', 'B3', 4),
    ('dining', 'TS1', 4), ('dining', 'TS2', 4), ('dining', 'TS3', 4),
    ('dining', 'THS1', 2), ('dining', 'THS2', 4)
  ) AS layout ("venue", "code", "capacity")
WHERE v."id" = t."venueId"
  AND v."slug" = layout."venue"
  AND t."code" = layout."code";

UPDATE "DiningTable" t
SET "active" = false,
    "updatedAt" = now() AT TIME ZONE 'UTC'
FROM "Venue" v
WHERE v."id" = t."venueId"
  AND t."active"
  AND (v."slug", t."code") IN (('dining', 'B4'), ('lounge', 'TDS5'), ('lounge', 'TS5'));

-- Only where the room exists: a new database gets its tables from the seed.
INSERT INTO "DiningTable" (
  "id", "createdAt", "updatedAt", "venueId", "code", "name", "kind", "capacity"
)
SELECT
  'table_dining_' || lower(seat."code"),
  now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC',
  v."id", seat."code", seat."name", 'COUNTER', 1
FROM "Venue" v,
  (VALUES ('S5', 'Counter seat 5'), ('S6', 'Counter seat 6')) AS seat ("code", "name")
WHERE v."slug" = 'dining'
ON CONFLICT ("venueId", "code") DO NOTHING;

-- The Diner's largest tables now seat 4, as the Lounge's do, so a party of 4
-- books online and 5 or more go to the team, in both rooms.
UPDATE "Venue"
SET "bigParty" = 5,
    "updatedAt" = now() AT TIME ZONE 'UTC'
WHERE "slug" = 'dining' AND "bigParty" = 4;
