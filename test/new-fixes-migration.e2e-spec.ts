import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { VENUES } from '../prisma/seed-data/reference';
import {
  createIsolatedDatabase,
  type IsolatedDatabase,
} from './isolated-database';

/**
 * The seating layout of the founder's new fixes of 2026-12-28, as its
 * migration writes it over the rooms the live database holds: the tables of
 * the plan before it, with one renamed and one already switched off by hand.
 *
 * Its own database. The migration has already run there once with no rows;
 * the fixtures are inserted afterwards and its data statements run again.
 */
const MIGRATIONS = join(__dirname, '..', 'prisma', 'migrations');

function seatingSql(): string {
  const [directory] = readdirSync(MIGRATIONS).filter((name) =>
    name.endsWith('_new_fixes'),
  );
  const sql = readFileSync(
    join(MIGRATIONS, directory, 'migration.sql'),
    'utf8',
  );
  const start = sql.indexOf('-- ## The seating layout');

  if (start === -1) throw new Error('The migration has no seating layout.');

  return sql.slice(start);
}

/** The rooms before the fixes: code to places. */
const BEFORE: Record<string, Record<string, number>> = {
  dining: {
    ...{ B1: 3, B2: 3, B3: 3, B4: 3, TS1: 2, TS2: 2, TS3: 2 },
    ...{ THS1: 3, THS2: 3, S1: 1, S2: 1, S3: 1, S4: 1 },
  },
  lounge: {
    ...{ TDS1: 4, TDS2: 4, TDS3: 4, TDS4: 4, TDS5: 4 },
    ...{ TS1: 2, TS2: 2, TS3: 2, TS4: 2, TS5: 2 },
  },
};

describe('the seating layout of the new fixes of 2026-12-28', () => {
  let database: IsolatedDatabase;
  let client: Client;

  beforeAll(async () => {
    database = await createIsolatedDatabase();
    client = new Client({ connectionString: database.url });
    await client.connect();

    for (const [slug, tables] of Object.entries(BEFORE)) {
      await client.query(
        `INSERT INTO "Venue" ("id", "updatedAt", "slug", "customerTitle", "staffName", "bigParty", "sort")
         VALUES ($1, now(), $1, $1, $1, $2, 1)`,
        [slug, slug === 'dining' ? 4 : 5],
      );
      for (const [code, capacity] of Object.entries(tables)) {
        await client.query(
          `INSERT INTO "DiningTable" ("id", "updatedAt", "venueId", "code", "name", "kind", "capacity", "active")
           VALUES ($1, now(), $2, $3, $4, 'DINING', $5, $6)`,
          [
            `${slug}-${code}`,
            slug,
            code,
            code === 'B1' ? 'The Founder’s Booth' : code,
            capacity,
            code !== 'TS5',
          ],
        );
      }
    }
  }, 120_000);

  afterAll(async () => {
    await client?.end();
    await database?.drop();
  });

  const tables = async () =>
    (
      await client.query<{
        id: string;
        venue: string;
        code: string;
        name: string;
        capacity: number;
        active: boolean;
      }>(
        `SELECT t."id", t."venueId" AS "venue", t."code", t."name", t."capacity", t."active"
           FROM "DiningTable" t ORDER BY t."venueId", t."code"`,
      )
    ).rows;

  it('leaves exactly the seed’s tables in use, and deletes none', async () => {
    await client.query(seatingSql());
    const after = await tables();

    for (const venue of VENUES) {
      const inUse = Object.fromEntries(
        after
          .filter((row) => row.venue === venue.slug && row.active)
          .map((row) => [row.code, row.capacity]),
      );

      expect(inUse).toEqual(
        Object.fromEntries(venue.tables.map((t) => [t.code, t.capacity])),
      );
    }

    // Past bills and bookings name these, so they stay, switched off.
    expect(after.filter((row) => !row.active).map((row) => row.id)).toEqual([
      'dining-B4',
      'lounge-TDS5',
      'lounge-TS5',
    ]);
    // A name staff gave a table is theirs.
    expect(after.find((row) => row.id === 'dining-B1')?.name).toBe(
      'The Founder’s Booth',
    );

    const venues = await client.query(
      'SELECT "slug", "bigParty" FROM "Venue" ORDER BY "slug"',
    );
    expect(venues.rows).toEqual([
      { slug: 'dining', bigParty: 5 },
      { slug: 'lounge', bigParty: 5 },
    ]);
  });

  it('changes nothing more when it runs again', async () => {
    const before = await tables();

    await client.query(seatingSql());

    expect(await tables()).toEqual(before);
  });
});
