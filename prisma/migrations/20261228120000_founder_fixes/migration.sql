-- The founder's fixes of 2026-12-28: the pork dishes, the phone number and
-- the social links.
--
-- Data only, and hand-written as a whole: no table, column, index or
-- constraint changes, so `prisma migrate diff --from-config-datasource
-- --to-schema prisma/schema.prisma --script` still prints an empty
-- migration.
--
-- Every statement matches only a row that still needs it, so running this
-- twice changes nothing the second time. Each changed row's `version` moves
-- by one, so a screen opened before this ran gets the stale-version 409
-- instead of saving the old values back, and `updatedAt` is stamped in UTC,
-- as Prisma writes it.
--
-- ## The menu
--
-- When this was written, staff had already added the three new dishes to the
-- live menu (`dabino-glazed-goat-ribs`, `honey-suya-prawn-skewers` and
-- `smoked-guinea-fowl`) and taken the three pork dishes off it. So nothing
-- is inserted here: a database without the new dishes gets them from the
-- data seed, which adds any dish whose slug is missing. A dish is never
-- deleted, because past orders point at it.

-- 1. The Sticky Hog, Sticky BBQ Pork Ribs and Honey Suya Pork Skewers are
--    off sale and off the website, where they are not already.
UPDATE "MenuItem"
SET "active" = false,
    "showOnline" = false,
    "version" = "version" + 1,
    "updatedAt" = now() AT TIME ZONE 'UTC'
WHERE "slug" IN (
    'the-sticky-hog', 'sticky-bbq-pork-ribs', 'honey-suya-pork-skewers'
  )
  AND ("active" OR "showOnline");

-- 2. No bacon in the hash browns. The slug stays: it is permanent, and never
--    shown. The description loses only its bacon, so other wording staff
--    have typed is kept.
UPDATE "MenuItem"
SET "name" = 'Hash Browns & Eggs',
    "description" = replace("description", ', streaky bacon', ''),
    "version" = "version" + 1,
    "updatedAt" = now() AT TIME ZONE 'UTC'
WHERE "slug" = 'hash-browns-and-eggs-with-bacon'
  AND (
    "name" = 'Hash Browns & Eggs with Bacon'
    OR "description" LIKE '%, streaky bacon%'
  );

-- 3. The guinea fowl's full name, where it still has the short one.
UPDATE "MenuItem"
SET "name" = 'Smoked Guinea Fowl with Yaji Honey',
    "version" = "version" + 1,
    "updatedAt" = now() AT TIME ZONE 'UTC'
WHERE "slug" = 'smoked-guinea-fowl'
  AND "name" = 'Smoked Guinea Fowl';

-- ## The business details
--
-- The one Business row is updated only while its phone is still 0911 350
-- 0003, compared as digits so any spelling is found. A number staff have
-- typed in Settings since is theirs: that row is left alone, its social
-- links included. The new number is the one TAY uses too, by the founder's
-- decision.
--
-- Instagram and X are set only where `socialLinks` is a JSON object, and
-- every other key is kept.
UPDATE "Business"
SET "phone" = '09113500004',
    "socialLinks" = CASE
      WHEN jsonb_typeof("socialLinks") = 'object'
        THEN "socialLinks" || jsonb_build_object(
          'instagram', 'https://www.instagram.com/cnc_dining',
          'x', 'https://x.com/cnc_dining'
        )
      ELSE "socialLinks"
    END,
    "version" = "version" + 1,
    "updatedAt" = now() AT TIME ZONE 'UTC'
WHERE regexp_replace("phone", '[^0-9]', '', 'g') ~ '^(0|234|2340)?9113500003$';
