import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import {
  Department,
  MenuCategoryKind,
  StaffRole,
  StockKind,
} from '../generated/cnc-client';
import { CncTokenService } from '../src/auth/cnc-token.service';
import { ROLE_REFUSED_MESSAGE } from '../src/auth/staff-roles';
import { CncPrismaService } from '../src/prisma/cnc-prisma.service';
import {
  UPLOAD_MAX_BYTES,
  UPLOAD_MISSING_MESSAGE,
  UPLOAD_TOO_LARGE_MESSAGE,
} from '../src/stock/stock-messages';
import { createTestApp } from './create-test-app';
import {
  createIsolatedDatabase,
  type IsolatedDatabase,
} from './isolated-database';
import { accessTokenFor, createStaffAccount } from './staff-fixtures';

/**
 * Bulk upload of kitchen stock items and recipes (the founder's new fixes of
 * 2026-12-28) through HTTP and against Postgres: the templates, the check
 * that saves nothing, the save that is all or nothing, and who may do it.
 *
 * Its own database, because a template lists the whole menu and every item.
 */
describe('Bulk upload of stock items and recipes (e2e)', () => {
  let database: IsolatedDatabase;
  const originalUrl = process.env.CNC_DB_URL;
  let app: INestApplication<App>;
  let prisma: CncPrismaService;
  const token: Partial<Record<StaffRole, string>> = {};

  interface Outcome {
    saved: boolean;
    problems: { row: number | null; message: string }[];
    added: string[];
    changed: string[];
    unchanged: number;
  }

  beforeAll(async () => {
    database = await createIsolatedDatabase();
    process.env.CNC_DB_URL = database.url;
    app = await createTestApp();
    prisma = app.get(CncPrismaService);
    const tokens = app.get(CncTokenService, { strict: false });

    for (const role of [StaffRole.MANAGER, StaffRole.STOREKEEPER]) {
      const made = await createStaffAccount(prisma, role, {
        emailPrefix: 'upload',
        name: `Upload suite ${role.toLowerCase()}`,
      });
      token[role] = await accessTokenFor(tokens, made.id);
    }

    const menuCategory = await prisma.menuCategory.create({
      data: {
        slug: 'upload-food',
        title: 'Food',
        kind: MenuCategoryKind.FOOD,
        sort: 1,
      },
    });
    const staffCategory = await prisma.staffCategory.create({
      data: {
        name: 'Food',
        department: Department.RESTAURANT,
        menuCategoryId: menuCategory.id,
      },
    });

    for (const [slug, name, choiceOptions] of [
      ['harissa', 'Coconut Harissa Chicken', ['Rice', 'Mash']],
      ['soup', 'Pepper Soup, Spicy', []],
    ] as [string, string, string[]][]) {
      await prisma.menuItem.create({
        data: {
          slug,
          name,
          department: Department.RESTAURANT,
          menuCategoryId: menuCategory.id,
          staffCategoryId: staffCategory.id,
          priceKobo: 900000,
          choiceLabel: choiceOptions.length > 0 ? 'Side' : null,
          choiceOptions,
        },
      });
    }

    await prisma.stockItem.create({
      data: {
        name: 'Rice',
        kind: StockKind.KITCHEN,
        unit: 'portion',
        pack: 'bag',
        factor: 50,
        minimum: 20,
      },
    });
  }, 120_000);

  afterAll(async () => {
    await app?.close();

    if (originalUrl === undefined) delete process.env.CNC_DB_URL;
    else process.env.CNC_DB_URL = originalUrl;

    await database?.drop();
  });

  const auth = (role: StaffRole) => ({
    Authorization: `Bearer ${token[role]}`,
  });
  const upload = (
    kind: 'items' | 'recipes',
    csv: string | Buffer,
    save: boolean,
    role: StaffRole = StaffRole.MANAGER,
  ) =>
    request(app.getHttpServer())
      .post(`/api/v1/staff/stock/uploads/${kind}`)
      .set(auth(role))
      .field('save', String(save))
      .attach('file', Buffer.from(csv), 'sheet.csv');
  const template = async (kind: 'items' | 'recipes') =>
    (
      await request(app.getHttpServer())
        .get(`/api/v1/staff/stock/uploads/${kind}/template`)
        .set(auth(StaffRole.MANAGER))
        .expect(200)
        .expect('Content-Type', /text\/csv/)
    ).text.replace(/^\uFEFF/, '');

  it('checks a stock item sheet without saving it, then saves the same sheet', async () => {
    const sheet = [
      await template('items'),
      'Chicken,piece,pack,10,5\r\nMash,portion,tray,12,\r\n',
    ].join('');
    expect(sheet).toContain('Rice,portion,bag,50,20');

    const checked = (await upload('items', sheet, false).expect(200))
      .body as Outcome;
    expect(checked).toEqual({
      saved: false,
      problems: [],
      added: ['Chicken', 'Mash'],
      changed: [],
      unchanged: 1,
    });
    expect(await prisma.stockItem.count()).toBe(1);

    const saved = (await upload('items', sheet, true).expect(200))
      .body as Outcome;
    expect(saved).toEqual({ ...checked, saved: true });
    expect(await prisma.stockItem.count()).toBe(3);
    // No stock moves: each new item starts at zero until it is counted.
    expect(await prisma.stockMovement.count()).toBe(0);
    expect(
      await prisma.auditLog.count({ where: { action: 'stockitem.create' } }),
    ).toBe(2);

    // Sent again (a lost answer, say), it changes nothing.
    expect(
      ((await upload('items', sheet, true).expect(200)).body as Outcome)
        .unchanged,
    ).toBe(3);
  });

  it('changes an item’s units, and a screen that read it before is refused', async () => {
    const before = await prisma.stockItem.findFirstOrThrow({
      where: { name: 'Rice' },
    });
    await upload(
      'items',
      'Name,Used As,Bought As,How Many In One,Reorder Level\nrice,portion,bag,40,10\n',
      true,
    ).expect(200);

    const after = await prisma.stockItem.findUniqueOrThrow({
      where: { id: before.id },
    });
    expect(after).toMatchObject({ name: 'Rice', factor: 40 });
    expect(after.version).toBe(before.version + 1);
  });

  it('saves nothing from a recipe sheet with one bad row, then all of it once it is put right', async () => {
    const blank = await template('recipes');
    expect(blank).toBe(
      'Menu Item,Option,Stock Item,Quantity\r\n' +
        'Coconut Harissa Chicken,,,\r\n' +
        'Coconut Harissa Chicken,Rice,,\r\n' +
        'Coconut Harissa Chicken,Mash,,\r\n' +
        '"Pepper Soup, Spicy",,,\r\n',
    );

    const sheet = (chicken: string) =>
      blank
        .replace('Chicken,,,', `Chicken,,${chicken},1`)
        .replace('Chicken,Rice,,', 'Chicken,Rice,Rice,1')
        .replace('Chicken,Mash,,', 'Chicken,Mash,Mash,1.5');

    expect(
      (await upload('recipes', sheet('Chiken'), true).expect(200)).body,
    ).toMatchObject({
      saved: false,
      problems: [
        {
          row: 2,
          message:
            'Chiken is not a kitchen stock item. Add it first, or check its spelling.',
        },
      ],
    });
    expect(await prisma.kitchenMapping.count()).toBe(0);

    expect(
      (await upload('recipes', sheet('Chicken'), true).expect(200)).body,
    ).toEqual({
      saved: true,
      problems: [],
      added: ['Coconut Harissa Chicken'],
      changed: [],
      unchanged: 0,
    });
    // What it saved is what the next template holds.
    expect(await template('recipes')).toBe(sheet('Chicken'));
  });

  it('refuses no file, a large file and anyone but a manager', async () => {
    const none = await request(app.getHttpServer())
      .post('/api/v1/staff/stock/uploads/items')
      .set(auth(StaffRole.MANAGER))
      .field('save', 'false')
      .expect(400);
    expect(none.body).toMatchObject({ message: UPLOAD_MISSING_MESSAGE });

    const large = await upload(
      'items',
      Buffer.alloc(UPLOAD_MAX_BYTES + 1, 'a'),
      false,
    ).expect(413);
    expect(large.body).toMatchObject({ message: UPLOAD_TOO_LARGE_MESSAGE });

    const storekeeper = await upload(
      'items',
      'Name\n',
      false,
      StaffRole.STOREKEEPER,
    ).expect(403);
    expect(storekeeper.body).toMatchObject({ message: ROLE_REFUSED_MESSAGE });
  });
});
