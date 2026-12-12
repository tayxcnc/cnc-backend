-- The founder's corrections of 2026-12-10, #6 and #9.
--
-- #6: a booking holds its table from its time for 3 hours, not for the
-- whole date. The one-booking-per-table-and-date index gives way to an
-- exclusion constraint: two Confirmed or Checked In bookings of one table
-- may not have overlapping windows. The window is the booking's wall-clock
-- start in Jos (its date plus its minutes) to 180 minutes later, as a
-- timestamp without time zone, so a late booking's window runs past
-- midnight into the next date and still meets a booking there.
-- `BOOKING_HOLD_MINUTES` in src/reception/reservation-rules.ts is the same
-- 180; a change to one is a change to both.
--
-- btree_gist gives GiST the `=` on "tableId". It is a trusted extension
-- (PostgreSQL 13+), so the database's owner may create it.
CREATE EXTENSION IF NOT EXISTS btree_gist;

DROP INDEX "Reservation_tableId_businessDate_key";

ALTER TABLE "Reservation"
  ADD CONSTRAINT "Reservation_tableId_window_excl"
  EXCLUDE USING gist (
    "tableId" WITH =,
    tsrange(
      "businessDate" + "startMinutes" * interval '1 minute',
      "businessDate" + ("startMinutes" + 180) * interval '1 minute'
    ) WITH &&
  )
  WHERE ("status" IN ('CONFIRMED', 'CHECKED_IN'));

-- #9: a bill opened on a free table seats it. The seating says so, so
-- checking in the booked guests at that table takes it over rather than
-- being refused. Nobody counted the guests, so a bill's seating may have
-- party 0; it still names someone (the bill's guest, or the bill).
ALTER TABLE "TableSession" ADD COLUMN "fromBill" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "TableSession" DROP CONSTRAINT "TableSession_shape_check";

ALTER TABLE "TableSession"
  ADD CONSTRAINT "TableSession_shape_check" CHECK (
    ("status" = 'OCCUPIED' AND "guest" <> '' AND ("party" > 0 OR "fromBill"))
    OR ("status" = 'LOCKED' AND "note" <> '' AND "party" >= 0)
  );
