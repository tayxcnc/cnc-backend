import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import {
  createIsolatedDatabase,
  type IsolatedDatabase,
} from './isolated-database';

/**
 * The founder's fixes of 2026-12-28 as a migration, run twice over the rows
 * it may meet: a menu still holding the pork dishes, the live menu as staff
 * had already changed it, and each kind of Business row.
 *
 * Its own database, because the suite rewrites the one Business row, which
 * every other suite reads. The migration has already run there once with no
 * rows (as on a fresh database); the fixtures are inserted afterwards.
 */
const MIGRATIONS = join(__dirname, '..', 'prisma', 'migrations');

/** A moment before the migration ran, so a stamped `updatedAt` shows. */
const BEFORE = new Date('2026-12-01T09:00:00.000Z');

interface ItemRow {
  slug: string;
  name: string;
  description: string;
  active: boolean;
  showOnline: boolean;
  version: number;
  updatedAt: Date;
}

interface BusinessRow {
  phone: string;
  socialLinks: unknown;
  version: number;
  updatedAt: Date;
}

function migrationSql(): string {
  const directories = readdirSync(MIGRATIONS).filter((name) =>
    name.endsWith('_founder_fixes'),
  );

  if (directories.length !== 1) {
    throw new Error(
      `Expected one founder fixes migration, found ${directories.length}.`,
    );
  }

  return readFileSync(
    join(MIGRATIONS, directories[0], 'migration.sql'),
    'utf8',
  );
}

describe("the migration of the founder's fixes of 2026-12-28", () => {
  let database: IsolatedDatabase;
  let client: Client;
  const sql = migrationSql();

  beforeAll(async () => {
    database = await createIsolatedDatabase();
    client = new Client({ connectionString: database.url });
    await client.connect();
    await client.query(
      `INSERT INTO "MenuCategory" ("id", "updatedAt", "slug", "title", "kind", "sort")
       VALUES ('mc', now(), 'the-grill', 'The Grill', 'FOOD', 1)`,
    );
    await client.query(
      `INSERT INTO "StaffCategory" ("id", "updatedAt", "name", "department", "menuCategoryId")
       VALUES ('sc', now(), 'The Grill', 'RESTAURANT', 'mc')`,
    );
  });

  afterAll(async () => {
    await client?.end();
    await database?.drop();
  });

  async function addItem(
    slug: string,
    name: string,
    description: string,
    onSale = true,
  ): Promise<void> {
    await client.query(
      `INSERT INTO "MenuItem"
         ("id", "updatedAt", "slug", "department", "staffCategoryId",
          "menuCategoryId", "name", "description", "priceKobo", "active",
          "showOnline", "version")
       VALUES ($1, $2, $1, 'RESTAURANT', 'sc', 'mc', $3, $4, 850000, $5, $5, 4)`,
      [slug, BEFORE, name, description, onSale],
    );
  }

  async function items(): Promise<Map<string, ItemRow>> {
    const { rows } = await client.query<ItemRow>(
      `SELECT "slug", "name", "description", "active", "showOnline",
              "version", "updatedAt"
       FROM "MenuItem"`,
    );

    return new Map(rows.map((row) => [row.slug, row]));
  }

  async function setBusiness(
    phone: string,
    socialLinks: unknown,
  ): Promise<void> {
    await client.query('DELETE FROM "Business"');
    await client.query(
      `INSERT INTO "Business"
         ("id", "updatedAt", "singleton", "name", "addressLine",
          "addressLines", "phone", "email", "registration", "socialLinks",
          "version")
       VALUES ('business', $1, true, 'Chef Noro Culinary',
          '7A Hospital Place, opposite Water Board, Jos, Plateau State',
          ARRAY['7A Hospital Place,', 'opposite Water Board, Jos'],
          $2, 'cnc@example.com', 'RC 765598', $3::jsonb, 4)`,
      [BEFORE, phone, JSON.stringify(socialLinks)],
    );
  }

  async function business(): Promise<BusinessRow> {
    const { rows } = await client.query<BusinessRow>(
      'SELECT "phone", "socialLinks", "version", "updatedAt" FROM "Business"',
    );

    expect(rows).toHaveLength(1);

    return rows[0];
  }

  describe('the menu', () => {
    const PORK = [
      'the-sticky-hog',
      'sticky-bbq-pork-ribs',
      'honey-suya-pork-skewers',
    ];

    beforeEach(async () => {
      await client.query('DELETE FROM "MenuItem"');
      await addItem(
        'the-suya-burger',
        'The Suya Burger',
        'Beef patty in a yaji crust',
      );
    });

    it('takes the pork dishes off sale and the bacon out of the hash browns, once, and touches no other dish', async () => {
      for (const slug of PORK) await addItem(slug, slug, 'Pork');
      await addItem(
        'hash-browns-and-eggs-with-bacon',
        'Hash Browns & Eggs with Bacon',
        'Crisp golden potato cakes, eggs to your preference, streaky bacon',
      );
      const untouched = (await items()).get('the-suya-burger');

      await client.query(sql);

      const first = await items();

      for (const slug of PORK) {
        expect(first.get(slug)).toMatchObject({
          active: false,
          showOnline: false,
          version: 5,
        });
      }

      expect(first.get('hash-browns-and-eggs-with-bacon')).toMatchObject({
        name: 'Hash Browns & Eggs',
        description: 'Crisp golden potato cakes, eggs to your preference',
        active: true,
        showOnline: true,
        version: 5,
      });
      expect(first.get('the-suya-burger')).toEqual(untouched);

      await client.query(sql);
      expect(await items()).toEqual(first);
    });

    it('on the menu staff have already changed, only gives the guinea fowl its full name', async () => {
      for (const slug of PORK) await addItem(slug, slug, 'Pork', false);
      await addItem('dabino-glazed-goat-ribs', 'Dabino Glazed Goat Ribs', 'x');
      await addItem('smoked-guinea-fowl', 'Smoked Guinea Fowl', 'Half fowl');
      const before = await items();

      await client.query(sql);

      const after = await items();

      expect(after.size).toBe(before.size);
      expect(after.get('smoked-guinea-fowl')).toMatchObject({
        name: 'Smoked Guinea Fowl with Yaji Honey',
        description: 'Half fowl',
        version: 5,
      });

      before.delete('smoked-guinea-fowl');
      after.delete('smoked-guinea-fowl');
      expect(after).toEqual(before);
    });
  });

  describe('the business details', () => {
    it.each(['09113500003', '+234 911 350 0003', '0911-350-0003'])(
      'moves a row holding %s to the new number, Instagram and X, keeping the other links, once',
      async (phone) => {
        await setBusiness(phone, {
          facebook: 'https://www.facebook.com/example',
          instagram: 'https://www.instagram.com/example',
        });

        await client.query(sql);

        const first = await business();

        expect(first).toMatchObject({
          phone: '09113500004',
          socialLinks: {
            facebook: 'https://www.facebook.com/example',
            instagram: 'https://www.instagram.com/cnc_dining',
            x: 'https://x.com/cnc_dining',
          },
          version: 5,
        });
        expect(first.updatedAt.getTime()).toBeGreaterThan(BEFORE.getTime());

        await client.query(sql);
        expect(await business()).toEqual(first);
      },
    );

    it('leaves a row whose phone staff have typed since as it is', async () => {
      await setBusiness('08031234567', {});
      const before = await business();

      await client.query(sql);

      expect(await business()).toEqual(before);
    });

    it('changes only the phone where the social links are not an object', async () => {
      await setBusiness('09113500003', []);

      await client.query(sql);

      expect(await business()).toMatchObject({
        phone: '09113500004',
        socialLinks: [],
        version: 5,
      });
    });
  });
});
