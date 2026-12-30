-- The amounts the founder's spreadsheet of 2026-12-29 left out, as the founder
-- gave them on 2026-12-30: Thai Coconut Green Curry's prawns, Coconut Harissa
-- Chicken's rice, and the Margherita's chicken and beef toppings. Each belongs
-- to one option, so only what the guest picks comes out of stock.
--
-- Data only, and safe to run twice. The rest of the three recipes stays as it
-- is, and a new database has no menu yet, so nothing here applies to it. The
-- toppings use the cuts the other pizzas use.
INSERT INTO "KitchenMapping" ("id", "updatedAt", "menuItemId", "stockItemId", "option", "qty")
SELECT 'recipe_' || md5(item."id" || '|' || line."option" || '|' || stock."id"),
  now() AT TIME ZONE 'UTC', item."id", stock."id", line."option", line."qty"
FROM (VALUES
  ('thai-coconut-green-curry', 'Prawns', 'Prawns', 150),
  ('coconut-harissa-chicken', 'Rice', 'Long grain rice', 150),
  ('margherita', 'Chicken', 'Chicken thigh, boneless', 100),
  ('margherita', 'Beef', 'Beef, lean (suya cut)', 100)
) AS line ("slug", "option", "ingredient", "qty")
JOIN "MenuItem" item
  ON item."slug" = line."slug" AND line."option" = ANY (item."choiceOptions")
JOIN "StockItem" stock
  ON lower(stock."name") = lower(line."ingredient") AND stock."kind" = 'KITCHEN'
ON CONFLICT ("menuItemId", "option", "stockItemId") DO UPDATE
SET "qty" = EXCLUDED."qty", "updatedAt" = EXCLUDED."updatedAt"
WHERE "KitchenMapping"."qty" <> EXCLUDED."qty";
