-- The menu part of the founder's new fixes of 2026-12-29. Data only, and safe
-- to run twice: each step looks for what it changes. Names and prices stay as
-- they are. A new database has no menu yet, so nothing here applies to it.

-- ## 1. Two new sections
--
-- Celebrations has a customer category of its own, after the food and before
-- the drinks. The website lists a category only when something in it is shown
-- online, so it stays off the website until staff choose Show Online.
UPDATE "MenuCategory"
SET "sort" = "sort" + 1,
    "updatedAt" = now() AT TIME ZONE 'UTC'
WHERE "kind" IN ('DRINKS', 'SLUSH')
  AND NOT EXISTS (SELECT 1 FROM "MenuCategory" WHERE "slug" = 'celebrations');

INSERT INTO "MenuCategory" ("id", "updatedAt", "slug", "title", "note", "kind", "sort")
SELECT 'menu_category_celebrations', now() AT TIME ZONE 'UTC', 'celebrations',
  'Celebrations', NULL, 'FOOD', max(food."sort") + 1
FROM "MenuCategory" food
WHERE food."kind" = 'FOOD'
HAVING count(*) > 0
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "StaffCategory" ("id", "updatedAt", "name", "department", "menuCategoryId")
SELECT 'staff_category_celebrations', now() AT TIME ZONE 'UTC', 'Celebrations',
  'RESTAURANT', category."id"
FROM "MenuCategory" category
WHERE category."slug" = 'celebrations'
ON CONFLICT ("name") DO NOTHING;

-- Bottles and Cans is a heading inside the customer's Drinks, as Fresh Juices is.
INSERT INTO "StaffCategory" ("id", "updatedAt", "name", "department", "menuCategoryId")
SELECT 'staff_category_bottles_and_cans', now() AT TIME ZONE 'UTC', 'Bottles and Cans',
  'BAR', category."id"
FROM "MenuCategory" category
WHERE category."slug" = 'drinks'
ON CONFLICT ("name") DO NOTHING;

-- ## 2. The items that move into them
UPDATE "MenuItem" item
SET "staffCategoryId" = section."id",
    "menuCategoryId" = section."menuCategoryId",
    "sort" = moved."sort",
    "version" = item."version" + 1,
    "updatedAt" = now() AT TIME ZONE 'UTC'
FROM "StaffCategory" section,
  (VALUES
    ('granite-celebration-per-guest', 1),
    ('marble-celebration-per-guest', 2),
    ('crystal-celebration-per-guest', 3),
    ('emerald-celebration-per-guest', 4)
  ) AS moved ("slug", "sort")
WHERE section."name" = 'Celebrations'
  AND item."slug" = moved."slug"
  AND item."department" = section."department"
  AND item."staffCategoryId" <> section."id";

UPDATE "MenuItem" item
SET "staffCategoryId" = section."id",
    "menuCategoryId" = section."menuCategoryId",
    "groupLabel" = 'Bottles and Cans',
    "version" = item."version" + 1,
    "updatedAt" = now() AT TIME ZONE 'UTC'
FROM "StaffCategory" section
WHERE section."name" = 'Bottles and Cans'
  AND item."department" = section."department"
  AND item."staffCategoryId" <> section."id"
  AND item."slug" IN (
    'big-coke', 'big-fanta', 'big-sprite', 'fanta-orange', 'schweppes', 'mini-sprite',
    'mini-coca-cola-cherry', 'mini-7up', 'mini-sunkist-orange',
    'mini-a-and-w-root-beer-non-alcoholic', 'mini-poppi-orange',
    'mini-poppi-shirley-temple', 'mini-poppi-wild-berry',
    'mini-fever-tree-ginger-beer-non-alcoholic', 'snapple-lemon-tea', 'snapple-peach-tea',
    'snapple-raspberry-tea', 'arizona-fruit-punch', 'arizona-mucho-mango',
    'arizona-watermelon', 'starbucks-frappuccino-mocha-bottle',
    'mini-welch-s-100-juice-concord-grape',
    'mini-welch-s-100-juice-orange-pineapple-apple', 'mini-welch-s-100-juice-apple',
    'mini-welch-s-fruit-drink-fruit-punch', 'mini-welch-s-fruit-drink-orange-pineapple',
    'mini-welch-s-fruit-drink-grape', 'welch-s-sparkling-red-grape-non-alcoholic-750ml',
    'welch-s-sparkling-white-grape-non-alcoholic-750ml', 'capri-sun-fruit-punch',
    'capri-sun-strawberry-kiwi', 'capri-sun-pacific-cooler', 'apple-and-eve-fruit-punch',
    'apple-and-eve-apple-juice', 'apple-and-eve-very-berry'
  );

-- ## 3. The last pork: "Delete all pork options"
UPDATE "MenuItem"
SET "choiceOptions" = array_remove("choiceOptions", 'Pork'),
    "version" = "version" + 1,
    "updatedAt" = now() AT TIME ZONE 'UTC'
WHERE "slug" = 'margherita' AND 'Pork' = ANY ("choiceOptions");

UPDATE "MenuItem"
SET "description" = 'Tomato, mozzarella, fresh basil, olive oil, with either chicken or beef',
    "version" = "version" + 1,
    "updatedAt" = now() AT TIME ZONE 'UTC'
WHERE "slug" = 'margherita' AND "description" ILIKE '%pork%';

UPDATE "MenuItem"
SET "description" = replace("description", 'bacon, ', ''),
    "version" = "version" + 1,
    "updatedAt" = now() AT TIME ZONE 'UTC'
WHERE "slug" = 'the-grand-english' AND "description" LIKE '%bacon, %';

-- ## 4. Drinks with a recipe are made drinks
--
-- The founder's spreadsheet gives these drinks a recipe from the kitchen's
-- stock. Only a made drink has one (the correction of 2026-12-10): it goes on
-- the kitchen docket and takes its ingredients from the kitchen, and nothing
-- from the bar's stock.
UPDATE "MenuItem"
SET "made" = true,
    "version" = "version" + 1,
    "updatedAt" = now() AT TIME ZONE 'UTC'
WHERE "department" = 'BAR'
  AND NOT "made"
  AND "slug" IN (
    'hibiscus-sunshine', 'saffron-mirage', 'green-static', 'firebrand', 'rose-cooler',
    'citrus-breeze', 'golden-hour-celebration-pour', 'midnight-vine-wine-alternative',
    'virgin-mojito', 'virgin-pina-colada', 'shirley-temple', 'fresh-lemonade',
    'orange-juice', 'watermelon-juice', 'pineapple-juice', 'apple-and-ginger-juice',
    'mango-juice', 'green-detox', 'beetroot-booster', 'citrus-immunity-blend',
    'celery-cleanse', 'tropical-mango-pineapple', 'berry-energy', 'peanut-butter-banana',
    'protein-tropical-blend', 'zobo-hibiscus-cooler', 'moringa-green',
    'tiger-nut-kunu-aya', 'baobab-blend', 'ginger-shot', 'beetroot-and-ginger-shot',
    'moringa-and-lime-shot', 'watermelon-and-mint-cooler-shot',
    'sugarcane-ginger-and-mint-elixir', 'carrot-and-ginger-immunity-booster',
    'turmeric-golden-shot', 'sunshine-fizz', 'purple-power', 'jungle-cooler',
    'zobo-fizz-kids', 'banana-date-shake', 'watermelon-splash', 'rainbow-party-punch-jug',
    'tropical-cooler-jug', 'espresso', 'macchiato', 'americano', 'cappuccino',
    'cafe-latte', 'flat-white', 'cafe-mocha', 'iced-latte', 'affogato',
    'spiced-plateau-latte', 'moroccan-mint-tea-nana', 'karak-chai',
    'saffron-and-cardamom-shai', 'japanese-matcha', 'masala-chai',
    'earl-grey-english-breakfast', 'jasmine-green-tea', 'rooibos', 'turkish-apple-tea',
    'kashmiri-noon-chai-pink-tea', 'hot-karkade-hibiscus', 'ginger-and-lemon-tisane',
    'chamomile-and-honey', 'thai-iced-tea-cha-yen', 'iced-karkade-hibiscus',
    'iced-moroccan-mint', 'southern-sweet-tea', 'hong-kong-iced-milk-tea',
    'iced-masala-chai'
  );

-- ## 5. CNC's Instagram
UPDATE "Business"
SET "socialLinks" = jsonb_set("socialLinks", '{instagram}', '"https://www.instagram.com/cncdining"'),
    "version" = "version" + 1,
    "updatedAt" = now() AT TIME ZONE 'UTC'
WHERE "socialLinks" ->> 'instagram' = 'https://www.instagram.com/cnc_dining';
