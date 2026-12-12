-- The founder's corrections of 2026-12-10, CNC #11: three more waste reasons.
-- Each value goes in before OTHER, so the enum keeps the forms' order.
ALTER TYPE "WasteReason" ADD VALUE 'RETURNED_BY_GUEST' BEFORE 'OTHER';
ALTER TYPE "WasteReason" ADD VALUE 'STAFF_MEAL' BEFORE 'OTHER';
ALTER TYPE "WasteReason" ADD VALUE 'COMPLIMENTARY' BEFORE 'OTHER';
