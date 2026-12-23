import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import {
  Department,
  MenuCategoryKind,
  StaffRole,
  StockKind,
  StockLocation,
  StockMovementType,
  TaskType,
} from '../generated/cnc-client';
import { CncTokenService } from '../src/auth/cnc-token.service';
import { CrosscheckStatus } from '../src/kitchen/kitchen-crosscheck';
import { SENT_LINE_MANAGER_MESSAGE } from '../src/orders/order-messages';
import { CncPrismaService } from '../src/prisma/cnc-prisma.service';
import { StockLedgerService } from '../src/stock/stock-ledger.service';
import { MediaStorage } from '../src/storage/media-storage';
import {
  TASK_NO_PHOTO_MESSAGE,
  TASK_NOT_FOUND_MESSAGE,
  TASK_PHOTO_ASSIGNEE_MESSAGE,
} from '../src/tasks/task-messages';
import { createTestApp } from './create-test-app';
import type { FakeMediaStorage } from './fake-media-storage';
import { createSeededSettingsIfMissing } from './seeded-settings';
import { accessTokenFor, createStaffAccount } from './staff-fixtures';
import { testImage } from './test-images';

/**
 * The founder's fixes of 2026-12-18 for CNC, through HTTP and against
 * Postgres:
 *
 * - Recipes: the kitchen reads a docket's recipe lines (recipe amount ×
 *   the dish's quantity), types what it used, Kitchen stock moves by what
 *   it typed, and an entry that differs from the recipe is flagged.
 * - A line already sent on a docket is lowered or removed by a Manager or
 *   the Owner only.
 * - A task's completion photo.
 *
 * (The booking hold from the booking's time is in the reception suite.)
 * Every dish, stock item and account is run-unique and never removed.
 */
describe('Founder’s fixes of 2026-12-18 (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: CncPrismaService;
  let storage: FakeMediaStorage;

  const token: Partial<Record<StaffRole, string>> = {};
  const staffId: Partial<Record<StaffRole, string>> = {};
  const tag = randomUUID().slice(0, 8);

  /** A dish with a recipe of rice and stew. */
  let jollof: { id: string; name: string };
  /** A dish with no recipe. */
  let plantain: { id: string; name: string };
  let riceId: string;
  let stewId: string;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(CncPrismaService);
    storage = app.get<FakeMediaStorage>(MediaStorage, { strict: false });
    await createSeededSettingsIfMissing(prisma);

    const tokens = app.get(CncTokenService, { strict: false });
    for (const role of [
      StaffRole.OWNER,
      StaffRole.MANAGER,
      StaffRole.WAITER,
      StaffRole.KITCHEN,
      StaffRole.CASHIER,
    ]) {
      const made = await createStaffAccount(prisma, role, {
        emailPrefix: 'fixes-1218',
        name: `Fixes ${role.toLowerCase()} ${tag}`,
      });
      token[role] = await accessTokenFor(tokens, made.id);
      staffId[role] = made.id;
    }

    const menuCategory = await prisma.menuCategory.create({
      data: {
        slug: `fixes-food-${tag}`,
        title: `Fixes food ${tag}`,
        kind: MenuCategoryKind.FOOD,
        sort: 904,
      },
    });
    const staffCategory = await prisma.staffCategory.create({
      data: {
        name: `Fixes food ${tag}`,
        department: Department.RESTAURANT,
        menuCategoryId: menuCategory.id,
      },
    });
    const dish = (name: string) =>
      prisma.menuItem.create({
        data: {
          slug: `fixes-${name.toLowerCase()}-${tag}`,
          department: Department.RESTAURANT,
          staffCategoryId: staffCategory.id,
          menuCategoryId: menuCategory.id,
          name: `${name} ${tag}`,
          priceKobo: 500000,
        },
        select: { id: true, name: true },
      });
    jollof = await dish('Jollof');
    plantain = await dish('Plantain');

    const kitchenItem = (name: string) =>
      prisma.stockItem.create({
        data: {
          name: `${name} ${tag}`,
          kind: StockKind.KITCHEN,
          unit: 'portion',
          pack: 'bag',
          factor: 10,
          minimum: 0,
        },
      });
    riceId = (await kitchenItem('Rice')).id;
    stewId = (await kitchenItem('Stew')).id;

    const ledger = app.get(StockLedgerService, { strict: false });
    await prisma.$transaction(async (tx) => {
      for (const stockItemId of [riceId, stewId]) {
        await ledger.move(tx, {
          stockItemId,
          location: StockLocation.KITCHEN,
          qty: 50,
          type: StockMovementType.STOCK_COUNT,
          ref: 'Opening balance',
          staffId: null,
        });
      }
    });

    await request(app.getHttpServer())
      .put(`/api/v1/staff/kitchen-mappings/${jollof.id}`)
      .set({ Authorization: `Bearer ${token[StaffRole.OWNER]}` })
      .send({
        lines: [
          { stockItemId: riceId, qty: 1.5 },
          { stockItemId: stewId, qty: 0.5 },
        ],
      })
      .expect(200);
  }, 120_000);

  afterAll(async () => {
    await app?.close();
  });

  const server = () => app.getHttpServer();
  const auth = (role: StaffRole) => ({
    Authorization: `Bearer ${token[role]}`,
  });
  const messageOf = (response: request.Response) =>
    (response.body as { message: unknown }).message;

  interface Order {
    id: string;
    version: number;
    lines: { menuItemId: string; qty: number }[];
  }

  interface Line {
    stockItemId: string;
    stockItemName: string;
    qty: number;
  }

  interface Entry {
    docketRef: string;
    version: number;
    lines: Line[];
    expected: Line[];
    recipeStatus: CrosscheckStatus;
    differs: boolean;
  }

  const open = async (): Promise<Order> =>
    (
      await request(server())
        .post('/api/v1/staff/orders')
        .set(auth(StaffRole.WAITER))
        .set('Idempotency-Key', randomUUID())
        .send({ department: Department.RESTAURANT })
        .expect(201)
    ).body as Order;

  const setLine = (
    order: Order,
    menuItemId: string,
    qty: number,
    role: StaffRole = StaffRole.WAITER,
  ) =>
    request(server())
      .put(`/api/v1/staff/orders/${order.id}/lines`)
      .set(auth(role))
      .send({ version: order.version, menuItemId, qty });

  const confirm = async (
    order: Order,
  ): Promise<{ order: Order; docket: { ref: string } }> =>
    (
      await request(server())
        .post(`/api/v1/staff/orders/${order.id}/confirm`)
        .set(auth(StaffRole.WAITER))
        .set('Idempotency-Key', randomUUID())
        .send({ version: order.version })
        .expect(200)
    ).body as { order: Order; docket: { ref: string } };

  /** A bill with the given dishes, sent to the kitchen. */
  const sentBill = async (dishes: [string, number][]) => {
    let order = await open();

    for (const [menuItemId, qty] of dishes) {
      order = (await setLine(order, menuItemId, qty).expect(200)).body as Order;
    }

    return confirm(order);
  };

  const kitchenBalance = async (stockItemId: string) =>
    (
      await prisma.stockBalance.findUniqueOrThrow({
        where: {
          stockItemId_location: {
            stockItemId,
            location: StockLocation.KITCHEN,
          },
        },
        select: { qty: true },
      })
    ).qty.toNumber();

  const saveEntry = (
    ref: string,
    lines: { stockItemId: string; qty: number }[],
    version?: number,
  ) =>
    request(server())
      .put(`/api/v1/staff/kitchen/entries/${encodeURIComponent(ref)}`)
      .set(auth(StaffRole.KITCHEN))
      .send({ lines, ...(version === undefined ? {} : { version }) });

  describe('recipes on the kitchen’s docket entry', () => {
    it('lists the recipe lines for a docket, recipe × quantity, and names a dish with no recipe', async () => {
      const { docket } = await sentBill([
        [jollof.id, 2],
        [plantain.id, 1],
      ]);

      const recipe = await request(server())
        .get(
          `/api/v1/staff/kitchen/recipes/${encodeURIComponent(docket.ref.toLowerCase())}`,
        )
        .set(auth(StaffRole.KITCHEN))
        .expect(200);

      expect(recipe.body).toEqual({
        docketRef: docket.ref,
        orderNumber: expect.any(String) as string,
        revision: 1,
        businessDate: expect.any(String) as string,
        lines: [
          expect.objectContaining({ stockItemId: riceId, qty: 3 }),
          expect.objectContaining({ stockItemId: stewId, qty: 1 }),
        ],
        missing: [plantain.name],
        entry: null,
      });

      // The dish with no recipe flags the entry even when the rest matches.
      const saved = (
        await saveEntry(docket.ref, [
          { stockItemId: riceId, qty: 3 },
          { stockItemId: stewId, qty: 1 },
        ]).expect(200)
      ).body as Entry;
      expect(saved).toMatchObject({
        recipeStatus: CrosscheckStatus.MAPPING_REQUIRED,
        differs: true,
      });
    });

    it('takes what the kitchen typed from Kitchen stock, and flags a difference from the recipe on the entry and in the list', async () => {
      const { docket } = await sentBill([[jollof.id, 2]]);
      const rice = await kitchenBalance(riceId);
      const stew = await kitchenBalance(stewId);

      const matched = (
        await saveEntry(docket.ref, [
          { stockItemId: riceId, qty: 3 },
          { stockItemId: stewId, qty: 1 },
        ]).expect(200)
      ).body as Entry;
      expect(matched).toMatchObject({
        recipeStatus: CrosscheckStatus.MATCHED,
        differs: false,
        expected: [
          expect.objectContaining({ stockItemId: riceId, qty: 3 }),
          expect.objectContaining({ stockItemId: stewId, qty: 1 }),
        ],
      });
      expect(await kitchenBalance(riceId)).toBe(rice - 3);
      expect(await kitchenBalance(stewId)).toBe(stew - 1);

      // More rice than the recipe: stock follows what was typed, flagged.
      const corrected = (
        await saveEntry(
          docket.ref,
          [
            { stockItemId: riceId, qty: 3.5 },
            { stockItemId: stewId, qty: 1 },
          ],
          matched.version,
        ).expect(200)
      ).body as Entry;
      expect(corrected).toMatchObject({
        recipeStatus: CrosscheckStatus.QUANTITY_MISMATCH,
        differs: true,
      });
      expect(await kitchenBalance(riceId)).toBe(rice - 3.5);

      const list = await request(server())
        .get('/api/v1/staff/kitchen/entries')
        .query({ q: docket.ref })
        .set(auth(StaffRole.KITCHEN))
        .expect(200);
      expect((list.body as { data: Entry[] }).data).toEqual([
        expect.objectContaining({
          docketRef: docket.ref,
          differs: true,
          recipeStatus: CrosscheckStatus.QUANTITY_MISMATCH,
        }),
      ]);

      const recipe = await request(server())
        .get(`/api/v1/staff/kitchen/recipes/${encodeURIComponent(docket.ref)}`)
        .set(auth(StaffRole.KITCHEN))
        .expect(200);
      expect(recipe.body).toMatchObject({
        missing: [],
        entry: { docketRef: docket.ref, differs: true },
      });
    });

    it('answers a docket nobody printed with 404, and keeps the read to the Kitchen and managers', async () => {
      await request(server())
        .get(`/api/v1/staff/kitchen/recipes/KOT-NONE-${tag}`)
        .set(auth(StaffRole.KITCHEN))
        .expect(404);
      await request(server())
        .get(`/api/v1/staff/kitchen/recipes/KOT-NONE-${tag}`)
        .set(auth(StaffRole.WAITER))
        .expect(403);
    });

    it('records the recipe save as "Recipe Saved"', async () => {
      const slug = (
        await prisma.menuItem.findUniqueOrThrow({
          where: { id: jollof.id },
          select: { slug: true },
        })
      ).slug;
      const response = await request(server())
        .get('/api/v1/staff/audit')
        .query({ ref: slug })
        .set(auth(StaffRole.OWNER))
        .expect(200);

      expect(
        (response.body as { data: { actionLabel: string }[] }).data.map(
          (row) => row.actionLabel,
        ),
      ).toContain('Recipe Saved');
    });
  });

  describe('lines already sent to the kitchen', () => {
    it('lets anyone add to a sent line, but only a Manager or the Owner lower or remove it', async () => {
      let { order } = await sentBill([[jollof.id, 3]]);

      const lower = await setLine(order, jollof.id, 2).expect(403);
      expect(messageOf(lower)).toBe(SENT_LINE_MANAGER_MESSAGE);
      const remove = await setLine(order, jollof.id, 0).expect(403);
      expect(messageOf(remove)).toBe(SENT_LINE_MANAGER_MESSAGE);

      // Adding is open, and so is taking back what was added and not sent.
      order = (await setLine(order, jollof.id, 4).expect(200)).body as Order;
      order = (await setLine(order, jollof.id, 3).expect(200)).body as Order;
      // A line not sent yet is the waiter's to remove.
      order = (await setLine(order, plantain.id, 1).expect(200)).body as Order;
      order = (await setLine(order, plantain.id, 0).expect(200)).body as Order;

      order = (
        await setLine(order, jollof.id, 1, StaffRole.MANAGER).expect(200)
      ).body as Order;
      expect(order.lines).toEqual([
        expect.objectContaining({ menuItemId: jollof.id, qty: 1 }),
      ]);
      order = (await setLine(order, jollof.id, 0, StaffRole.OWNER).expect(200))
        .body as Order;
      expect(order.lines).toEqual([]);
    });
  });

  describe('a task’s completion photo', () => {
    interface Task {
      id: string;
      version: number;
      completionPhotoAt: string | null;
    }

    const newTask = async (): Promise<Task> =>
      (
        await request(server())
          .post('/api/v1/staff/tasks')
          .set(auth(StaffRole.MANAGER))
          .set('Idempotency-Key', randomUUID())
          .send({
            title: `Clean the fryer ${tag}`,
            type: TaskType.GENERAL,
            status: 'OPEN',
            assignedToId: staffId[StaffRole.KITCHEN],
          })
          .expect(201)
      ).body as Task;

    const attach = (task: Task, role: StaffRole, file: Buffer) =>
      request(server())
        .post(`/api/v1/staff/tasks/${task.id}/photo`)
        .set(auth(role))
        .attach('photo', file, 'done.jpg');

    it('takes the assignee’s photo, replaces it, and leaves the task’s version as it was', async () => {
      const task = await newTask();
      expect(task.completionPhotoAt).toBeNull();

      await request(server())
        .get(`/api/v1/staff/tasks/${task.id}/photo`)
        .set(auth(StaffRole.KITCHEN))
        .expect(404)
        .expect((response) =>
          expect(messageOf(response)).toBe(TASK_NO_PHOTO_MESSAGE),
        );

      const first = (
        await attach(
          task,
          StaffRole.KITCHEN,
          await testImage(2400, 1200),
        ).expect(200)
      ).body as Task;
      expect(first.completionPhotoAt).toEqual(expect.any(String));
      expect(first.version).toBe(task.version);

      const stored = await prisma.task.findUniqueOrThrow({
        where: { id: task.id },
        select: { completionPhotoUrl: true },
      });
      const firstName = stored.completionPhotoUrl!.replace(
        /^gs:\/\/[^/]+\//,
        '',
      );
      expect(firstName).toMatch(new RegExp(`^task/${task.id}/photo-`));

      const read = await request(server())
        .get(`/api/v1/staff/tasks/${task.id}/photo`)
        .set(auth(StaffRole.MANAGER))
        .expect(200);
      expect(read.headers['content-type']).toBe('image/jpeg');

      // A manager may replace it; the first object is removed.
      await attach(task, StaffRole.MANAGER, await testImage(400, 300)).expect(
        200,
      );
      expect(storage.objects.has(firstName)).toBe(false);

      // The next save still names the version the screen read.
      await request(server())
        .patch(`/api/v1/staff/tasks/${task.id}`)
        .set(auth(StaffRole.KITCHEN))
        .send({
          version: task.version,
          title: `Clean the fryer ${tag}`,
          type: TaskType.GENERAL,
          status: 'DONE',
        })
        .expect(200);
    });

    it('refuses anyone but the assignee or a manager, and hides the photo from those who do not see the task', async () => {
      const task = await newTask();

      const refused = await attach(
        task,
        StaffRole.CASHIER,
        await testImage(200, 200),
      ).expect(403);
      expect(messageOf(refused)).toBe(TASK_PHOTO_ASSIGNEE_MESSAGE);

      await attach(task, StaffRole.KITCHEN, await testImage(200, 200)).expect(
        200,
      );
      const hidden = await request(server())
        .get(`/api/v1/staff/tasks/${task.id}/photo`)
        .set(auth(StaffRole.CASHIER))
        .expect(404);
      expect(messageOf(hidden)).toBe(TASK_NOT_FOUND_MESSAGE);

      await request(server())
        .post(`/api/v1/staff/tasks/no-such-task-${tag}/photo`)
        .set(auth(StaffRole.MANAGER))
        .attach('photo', await testImage(200, 200), 'done.jpg')
        .expect(404);
    });
  });
});
