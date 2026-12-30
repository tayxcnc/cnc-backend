import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import {
  createIsolatedDatabase,
  type IsolatedDatabase,
} from './isolated-database';

/**
 * The menu sections, stock items and recipes of the founder's new fixes of
 * 2026-12-29, and the amounts the founder added the day after, as their three
 * migrations write them over a menu like the live one: a Celebration package
 * and a bottled drink in their old sections, a recipe to replace, and stock
 * items already in the app.
 *
 * Its own database. The migrations have already run there once with no rows;
 * the fixtures are inserted afterwards and all three are run again.
 */
const MIGRATIONS = join(__dirname, '..', 'prisma', 'migrations');

function migrationSql(ending: string): string {
  const [directory] = readdirSync(MIGRATIONS).filter((name) =>
    name.endsWith(ending),
  );

  return readFileSync(join(MIGRATIONS, directory, 'migration.sql'), 'utf8');
}

interface ItemRow {
  slug: string;
  section: string;
  category: string;
  groupLabel: string | null;
  name: string;
  priceKobo: number;
  made: boolean;
  description: string;
  choiceOptions: string[];
  version: number;
}

describe('the menu sections and recipes of the new fixes of 2026-12-29', () => {
  let database: IsolatedDatabase;
  let client: Client;

  const rows = async <Row extends object>(sql: string): Promise<Row[]> =>
    (await client.query<Row>(sql)).rows;

  const items = async () =>
    new Map(
      (
        await rows<ItemRow>(
          `SELECT item."slug", section."name" AS "section",
                  category."slug" AS "category", item."groupLabel",
                  item."name", item."priceKobo", item."made",
                  item."description", item."choiceOptions", item."version"
             FROM "MenuItem" item
             JOIN "StaffCategory" section ON section."id" = item."staffCategoryId"
             JOIN "MenuCategory" category ON category."id" = item."menuCategoryId"
            ORDER BY item."slug"`,
        )
      ).map((row) => [row.slug, row]),
    );

  /** Every recipe line: "dish / option / ingredient" to the quantity. */
  const recipes = async () =>
    new Map(
      (
        await rows<{ line: string; qty: number }>(
          `SELECT item."slug" || ' / ' || recipe."option" || ' / ' || stock."name" AS "line",
                  recipe."qty"::float8 AS "qty"
             FROM "KitchenMapping" recipe
             JOIN "MenuItem" item ON item."id" = recipe."menuItemId"
             JOIN "StockItem" stock ON stock."id" = recipe."stockItemId"
            ORDER BY 1`,
        )
      ).map((row) => [row.line, row.qty]),
    );

  const stock = () =>
    rows<{ name: string; pack: string; unit: string; factor: number }>(
      `SELECT "name", "pack", "unit", "factor" FROM "StockItem" ORDER BY "name"`,
    );

  const run = async () => {
    for (const ending of ['_menu_sections', '_recipes', '_recipe_amounts']) {
      await client.query('BEGIN');
      await client.query(migrationSql(ending));
      await client.query('COMMIT');
    }
  };

  beforeAll(async () => {
    database = await createIsolatedDatabase();
    client = new Client({ connectionString: database.url });
    await client.connect();
    await client.query(`
      INSERT INTO "MenuCategory" ("id", "updatedAt", "slug", "title", "kind", "sort") VALUES
        ('signatures', now(), 'global-signatures', 'Global Signatures', 'FOOD', 1),
        ('sweet', now(), 'something-sweet', 'Something Sweet', 'FOOD', 2),
        ('drinks', now(), 'drinks', 'Drinks', 'DRINKS', 3),
        ('slush', now(), 'slush', 'Slush', 'SLUSH', 4);
      INSERT INTO "StaffCategory" ("id", "updatedAt", "name", "department", "menuCategoryId") VALUES
        ('sc-signatures', now(), 'Global Signatures', 'RESTAURANT', 'signatures'),
        ('sc-classics', now(), 'The Classics', 'BAR', 'drinks');
      INSERT INTO "StockItem" ("id", "updatedAt", "name", "kind", "unit", "pack", "factor", "minimum") VALUES
        ('eggs', now(), 'EGGS', 'KITCHEN', 'pc', 'crate', 30, 12),
        ('jasmine', now(), 'Jasmine Rice', 'KITCHEN', 'portion', 'Bag', 50, 10);
    `);

    for (const [slug, department, section, category, options] of [
      [
        'granite-celebration-per-guest',
        'RESTAURANT',
        'sc-signatures',
        'signatures',
        [],
      ],
      [
        'masa-and-suya',
        'RESTAURANT',
        'sc-signatures',
        'signatures',
        ['Suya beef', 'Sweet with Plateau honey'],
      ],
      [
        'margherita',
        'RESTAURANT',
        'sc-signatures',
        'signatures',
        ['Chicken', 'Beef', 'Pork'],
      ],
      [
        'thai-coconut-green-curry',
        'RESTAURANT',
        'sc-signatures',
        'signatures',
        ['Chicken', 'Prawns'],
      ],
      [
        'coconut-harissa-chicken',
        'RESTAURANT',
        'sc-signatures',
        'signatures',
        ['Rice', 'Mash'],
      ],
      ['the-grand-english', 'RESTAURANT', 'sc-signatures', 'signatures', []],
      ['jollof-rice', 'RESTAURANT', 'sc-signatures', 'signatures', []],
      ['big-coke', 'BAR', 'sc-classics', 'drinks', []],
      ['orange-juice', 'BAR', 'sc-classics', 'drinks', []],
    ] as const) {
      await client.query(
        `INSERT INTO "MenuItem"
           ("id", "updatedAt", "slug", "department", "staffCategoryId",
            "menuCategoryId", "name", "description", "priceKobo", "choiceOptions")
         VALUES ($1, now(), $1, $2::"Department", $3, $4, $1, 'Toast, bacon, sausage', 350000, $5)`,
        [slug, department, section, category, options],
      );
    }

    // The old recipe, which the spreadsheet's replaces whole.
    await client.query(
      `INSERT INTO "KitchenMapping" ("id", "updatedAt", "menuItemId", "stockItemId", "qty")
       VALUES ('old', now(), 'masa-and-suya', 'jasmine', 1)`,
    );
    await client.query(`
      INSERT INTO "Business"
        ("id", "updatedAt", "singleton", "name", "addressLine", "addressLines",
         "phone", "email", "registration", "socialLinks")
      VALUES ('business', now(), true, 'CNC', 'Jos', ARRAY['Jos'], '09113500004',
        'cnc@example.com', 'RC 765598',
        '{"x": "https://x.com/cnc_dining", "instagram": "https://www.instagram.com/cnc_dining"}')`);
    await run();
  });

  afterAll(async () => {
    await client?.end();
    await database?.drop();
  });

  it('adds Celebrations after the food and before the drinks', async () => {
    const categories = await rows<{ slug: string }>(
      'SELECT "slug" FROM "MenuCategory" ORDER BY "sort"',
    );

    expect(categories.map((row) => row.slug)).toEqual([
      'global-signatures',
      'something-sweet',
      'celebrations',
      'drinks',
      'slush',
    ]);
  });

  it('moves the packages and the bottled drinks, keeping names and prices, and leaves made drinks', async () => {
    const menu = await items();

    expect(menu.get('granite-celebration-per-guest')).toMatchObject({
      section: 'Celebrations',
      category: 'celebrations',
      priceKobo: 350000,
      version: 1,
    });
    expect(menu.get('big-coke')).toMatchObject({
      section: 'Bottles and Cans',
      category: 'drinks',
      groupLabel: 'Bottles and Cans',
      name: 'big-coke',
      priceKobo: 350000,
      made: false,
    });
    expect(menu.get('orange-juice')).toMatchObject({
      section: 'The Classics',
      made: true,
    });
  });

  it('takes out the pork option and the bacon', async () => {
    const menu = await items();

    expect(menu.get('margherita')?.choiceOptions).toEqual(['Chicken', 'Beef']);
    expect(menu.get('the-grand-english')?.description).toBe('Toast, sausage');
  });

  it('adds the missing stock items and keeps the ones already there', async () => {
    const held = await stock();

    // Everything on the spreadsheet: 178 new, and two that were there.
    expect(held).toHaveLength(180);
    expect(held.filter((item) => /^eggs$/i.test(item.name))).toEqual([
      { name: 'EGGS', pack: 'crate', unit: 'pc', factor: 30 },
    ]);
    expect(held.find((item) => item.name === 'Jasmine Rice')).toEqual({
      name: 'Jasmine Rice',
      pack: 'kg',
      unit: 'g',
      factor: 1000,
    });
    expect(held).toContainEqual({
      name: 'Brioche loaf',
      pack: 'loaf',
      unit: 'slice',
      factor: 12,
    });
  });

  it('replaces the old recipe, with the ingredients only one option adds under it', async () => {
    const lines = [...(await recipes())].filter(([line]) =>
      line.startsWith('masa-and-suya'),
    );

    expect(Object.fromEntries(lines)).toEqual(
      Object.fromEntries([
        ['masa-and-suya /  / Masa rice', 90],
        ['masa-and-suya /  / Vegetable oil', 20],
        ['masa-and-suya / Suya beef / Beef, lean (suya cut)', 80],
        ['masa-and-suya / Suya beef / Onions', 20],
        ['masa-and-suya / Suya beef / Yaji (suya spice)', 8],
        ['masa-and-suya / Sweet with Plateau honey / Honey', 15],
      ]),
    );
  });

  it('gives each option of the three dishes the founder completed its own amount', async () => {
    const lines = [...(await recipes())].filter(([line]) =>
      /^(thai-coconut|coconut-harissa|margherita)/.test(line),
    );

    expect(Object.fromEntries(lines)).toEqual({
      'thai-coconut-green-curry /  / Coconut milk': 200,
      'thai-coconut-green-curry /  / Green curry paste': 30,
      'thai-coconut-green-curry /  / Fresh herbs (parsley, coriander, basil)': 5,
      'thai-coconut-green-curry /  / Jasmine Rice': 150,
      'thai-coconut-green-curry / Chicken / Chicken thigh, boneless': 180,
      'thai-coconut-green-curry / Prawns / Prawns': 150,
      'coconut-harissa-chicken /  / Chicken thigh, boneless': 200,
      'coconut-harissa-chicken /  / Coconut milk': 150,
      'coconut-harissa-chicken /  / Harissa': 25,
      'coconut-harissa-chicken / Mash / Potatoes': 150,
      'coconut-harissa-chicken / Rice / Long grain rice': 150,
      'margherita /  / Pizza dough ball': 1,
      'margherita /  / Tomatoes': 78,
      'margherita /  / Onions': 6,
      'margherita /  / Garlic': 1,
      'margherita /  / Olive oil': 13,
      'margherita /  / Mozzarella': 100,
      'margherita /  / Fresh herbs (parsley, coriander, basil)': 5,
      'margherita / Chicken / Chicken thigh, boneless': 100,
      'margherita / Beef / Beef, lean (suya cut)': 100,
    });
  });

  it('points CNC’s Instagram at @cncdining and leaves X', async () => {
    const [business] = await rows<{ socialLinks: unknown }>(
      'SELECT "socialLinks" FROM "Business"',
    );

    expect(business.socialLinks).toEqual({
      x: 'https://x.com/cnc_dining',
      instagram: 'https://www.instagram.com/cncdining',
    });
  });

  it('changes nothing when it runs again', async () => {
    const before = [await items(), await recipes(), await stock()];

    await run();

    expect([await items(), await recipes(), await stock()]).toEqual(before);
  });
});
