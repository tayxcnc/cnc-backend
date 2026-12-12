import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import {
  Department,
  MenuCategoryKind,
  OrderStatus,
  StaffRole,
  StockKind,
  StockLocation,
  StockMovementType,
} from '../generated/cnc-client';
import { CncTokenService } from '../src/auth/cnc-token.service';
import { MADE_DRINK_ONLY_MESSAGE } from '../src/menu/menu-messages';
import {
  BAR_NO_DOCKETS_MESSAGE,
  PAYMENT_CONFIRM_FIRST_MESSAGE,
} from '../src/orders/order-messages';
import { CncPrismaService } from '../src/prisma/cnc-prisma.service';
import { StockLedgerService } from '../src/stock/stock-ledger.service';
import { MAPPING_FOOD_MESSAGE } from '../src/stock/stock-messages';
import { createTestApp } from './create-test-app';
import { createSeededSettingsIfMissing } from './seeded-settings';
import { accessTokenFor, createStaffAccount } from './staff-fixtures';
import { plainQtys } from './stock-rows';

/**
 * The founder's corrections #2 and #3 of 2026-12-10 through HTTP and
 * against Postgres.
 *
 * #2, made drinks: a Bar drink marked as made goes on a kitchen docket like
 * food, the kitchen enters its ingredients from Kitchen stock against that
 * docket, and it takes nothing from Bar stock, on settling or reversing. A
 * bought drink on the same bill moves Bar stock as before and gets no
 * docket.
 *
 * #3, decimals: every stock quantity takes up to 3 decimal places, and the
 * ledger stays exact (three issues of 0.1 leave 2.7 of 3, not 2.6999…).
 *
 * Every dish, drink, stock item and account is run-unique and never
 * removed; the suite never edits a seeded row or the settings.
 */
describe('Made drinks and decimal stock (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: CncPrismaService;
  let ledger: StockLedgerService;

  const token: Partial<Record<StaffRole, string>> = {};
  const tag = randomUUID().slice(0, 8);

  let barCategoryId: string;
  let foodCategoryId: string;
  /** A made drink (a cocktail), created through menu.save. */
  let cocktail: { id: string; name: string; stockItemId: string };
  /** A bought drink with its paired Bar stock item. */
  let cola: { id: string; stockItemId: string };
  /** A Kitchen stock item the cocktail's ingredients come from. */
  let syrupId: string;
  /** A Kitchen stock item issued from the Store in packs of 3. */
  let flourId: string;

  const OPENING = 40;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(CncPrismaService);
    ledger = app.get(StockLedgerService, { strict: false });
    await createSeededSettingsIfMissing(prisma);

    const tokens = app.get(CncTokenService, { strict: false });
    for (const role of [
      StaffRole.OWNER,
      StaffRole.BARTENDER,
      StaffRole.KITCHEN,
      StaffRole.STOREKEEPER,
    ]) {
      const made = await createStaffAccount(prisma, role, {
        emailPrefix: 'made-drinks',
        name: `Made drinks ${role.toLowerCase()} ${tag}`,
      });
      token[role] = await accessTokenFor(tokens, made.id);
    }

    const category = async (kind: MenuCategoryKind, department: Department) => {
      const menuCategory = await prisma.menuCategory.create({
        data: {
          slug: `made-${kind.toLowerCase()}-${tag}`,
          title: `Made ${kind} ${tag}`,
          kind,
          sort: 903,
        },
      });

      return (
        await prisma.staffCategory.create({
          data: {
            name: `Made ${department} ${tag}`,
            department,
            menuCategoryId: menuCategory.id,
          },
        })
      ).id;
    };
    barCategoryId = await category(MenuCategoryKind.DRINKS, Department.BAR);
    foodCategoryId = await category(
      MenuCategoryKind.FOOD,
      Department.RESTAURANT,
    );

    const colaItem = await prisma.menuItem.create({
      data: {
        slug: `made-cola-${tag}`,
        department: Department.BAR,
        staffCategoryId: barCategoryId,
        menuCategoryId: (
          await prisma.staffCategory.findUniqueOrThrow({
            where: { id: barCategoryId },
          })
        ).menuCategoryId,
        name: `Cola ${tag}`,
        priceKobo: 100000,
      },
    });
    const colaStock = await prisma.stockItem.create({
      data: {
        name: colaItem.name,
        kind: StockKind.BAR,
        unit: 'serving',
        pack: 'batch',
        factor: 12,
        minimum: 12,
        menuItemId: colaItem.id,
      },
    });
    cola = { id: colaItem.id, stockItemId: colaStock.id };

    const kitchenItem = (name: string, factor: number) =>
      prisma.stockItem.create({
        data: {
          name: `${name} ${tag}`,
          kind: StockKind.KITCHEN,
          unit: 'portion',
          pack: 'bag',
          factor,
          minimum: 0,
        },
      });
    syrupId = (await kitchenItem('Syrup', 10)).id;
    flourId = (await kitchenItem('Flour', 3)).id;

    await prisma.$transaction(async (tx) => {
      await ledger.move(tx, {
        stockItemId: cola.stockItemId,
        location: StockLocation.BAR,
        qty: OPENING,
        type: StockMovementType.STOCK_COUNT,
        ref: 'Opening balance',
        staffId: null,
      });
      await ledger.move(tx, {
        stockItemId: syrupId,
        location: StockLocation.KITCHEN,
        qty: OPENING,
        type: StockMovementType.STOCK_COUNT,
        ref: 'Opening balance',
        staffId: null,
      });
      await ledger.move(tx, {
        stockItemId: flourId,
        location: StockLocation.STORE,
        qty: 3,
        type: StockMovementType.STOCK_COUNT,
        ref: 'Opening balance',
        staffId: null,
      });
    });

    // The cocktail goes in as the Owner adds it on Menu & Prices: made.
    const created = await request(app.getHttpServer())
      .post('/api/v1/staff/menu')
      .set({ Authorization: `Bearer ${token[StaffRole.OWNER]}` })
      .set('Idempotency-Key', randomUUID())
      .send({
        name: `Chapman ${tag}`,
        priceKobo: 300000,
        department: Department.BAR,
        staffCategoryId: barCategoryId,
        made: true,
      })
      .expect(201);
    const body = created.body as {
      id: string;
      name: string;
      made: boolean;
      stockItemId: string;
    };
    expect(body.made).toBe(true);
    cocktail = { id: body.id, name: body.name, stockItemId: body.stockItemId };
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
    number: string;
    status: OrderStatus;
    version: number;
    revision: number;
    unsentChanges: boolean;
    kitchenLines: number;
    totals: { balanceKobo: number };
    latestDocket: { ref: string; items: { menuItemId: string }[] } | null;
  }

  const open = async (): Promise<Order> =>
    (
      await request(server())
        .post('/api/v1/staff/orders')
        .set(auth(StaffRole.BARTENDER))
        .set('Idempotency-Key', randomUUID())
        .send({ department: Department.BAR })
        .expect(201)
    ).body as Order;

  const line = async (
    order: Order,
    menuItemId: string,
    qty: number,
  ): Promise<Order> =>
    (
      await request(server())
        .put(`/api/v1/staff/orders/${order.id}/lines`)
        .set(auth(StaffRole.BARTENDER))
        .send({ version: order.version, menuItemId, qty })
        .expect(200)
    ).body as Order;

  const command = (path: string, role: StaffRole, order: Order, body = {}) =>
    request(server())
      .post(`/api/v1/staff/orders/${order.id}/${path}`)
      .set(auth(role))
      .set('Idempotency-Key', randomUUID())
      .send({ version: order.version, ...body });

  const movementsFor = async (ref: string) =>
    plainQtys(
      await prisma.stockMovement.findMany({
        where: { ref },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { stockItemId: true, qty: true, type: true, location: true },
      }),
    );

  const balance = async (stockItemId: string, location: StockLocation) =>
    (
      await prisma.stockBalance.findUnique({
        where: { stockItemId_location: { stockItemId, location } },
        select: { qty: true },
      })
    )?.qty.toNumber() ?? 0;

  describe('marking a drink as made (menu.save)', () => {
    it('keeps "made" to Bar items, and lets the Owner turn it off and on', async () => {
      const dish = await request(server())
        .post('/api/v1/staff/menu')
        .set(auth(StaffRole.OWNER))
        .set('Idempotency-Key', randomUUID())
        .send({
          name: `Made dish ${tag}`,
          priceKobo: 100000,
          department: Department.RESTAURANT,
          staffCategoryId: foodCategoryId,
          made: true,
        })
        .expect(400);
      expect([messageOf(dish)].flat()).toEqual([MADE_DRINK_ONLY_MESSAGE]);

      const current = await prisma.menuItem.findUniqueOrThrow({
        where: { id: cola.id },
        select: { version: true },
      });
      const on = await request(server())
        .patch(`/api/v1/staff/menu/${cola.id}`)
        .set(auth(StaffRole.OWNER))
        .send({ version: current.version, made: true })
        .expect(200);
      expect((on.body as { made: boolean }).made).toBe(true);
      const off = await request(server())
        .patch(`/api/v1/staff/menu/${cola.id}`)
        .set(auth(StaffRole.OWNER))
        .send({
          version: (on.body as { version: number }).version,
          made: false,
        })
        .expect(200);
      expect((off.body as { made: boolean }).made).toBe(false);
    });
  });

  describe('a Bar bill with a made drink (correction #2)', () => {
    it('sends the made drink on a docket, takes no Bar stock for it, and the kitchen enters its ingredients', async () => {
      let bill = await line(await open(), cocktail.id, 2);
      bill = await line(bill, cola.id, 1);
      expect(bill).toMatchObject({ kitchenLines: 1, unsentChanges: true });

      // Payment waits for the docket, as it does for food.
      const early = await command('payment', StaffRole.BARTENDER, bill).expect(
        409,
      );
      expect(messageOf(early)).toBe(PAYMENT_CONFIRM_FIRST_MESSAGE);

      const confirmed = (
        await command('confirm', StaffRole.BARTENDER, bill).expect(200)
      ).body as { order: Order; docket: { ref: string; items: unknown[] } };
      bill = confirmed.order;
      expect(confirmed.docket.items).toEqual([
        expect.objectContaining({ menuItemId: cocktail.id, qty: 2 }),
      ]);
      expect(bill).toMatchObject({ unsentChanges: false, revision: 1 });

      // The kitchen enters what went into the two cocktails: Kitchen stock.
      const syrupBefore = await balance(syrupId, StockLocation.KITCHEN);
      await request(server())
        .put(
          `/api/v1/staff/kitchen/entries/${encodeURIComponent(confirmed.docket.ref)}`,
        )
        .set(auth(StaffRole.KITCHEN))
        .send({ lines: [{ stockItemId: syrupId, qty: 0.25 }] })
        .expect(200);
      expect(await balance(syrupId, StockLocation.KITCHEN)).toBe(
        syrupBefore - 0.25,
      );

      bill = (await command('payment', StaffRole.BARTENDER, bill).expect(200))
        .body as Order;
      const cocktailBar = await balance(
        cocktail.stockItemId,
        StockLocation.BAR,
      );
      const colaBar = await balance(cola.stockItemId, StockLocation.BAR);
      bill = (
        await command('settle', StaffRole.BARTENDER, bill, {
          payments: [{ method: 'CASH', amountKobo: bill.totals.balanceKobo }],
        }).expect(200)
      ).body as Order;
      expect(bill.status).toBe(OrderStatus.SETTLED);

      // Only the bought drink left the Bar.
      expect(await movementsFor(bill.number)).toEqual([
        {
          stockItemId: cola.stockItemId,
          qty: -1,
          type: StockMovementType.BAR_SALE,
          location: StockLocation.BAR,
        },
      ]);
      expect(await balance(cola.stockItemId, StockLocation.BAR)).toBe(
        colaBar - 1,
      );
      expect(await balance(cocktail.stockItemId, StockLocation.BAR)).toBe(
        cocktailBar,
      );

      // Reversing returns the bought drink only.
      const reversed = (
        await command('reverse', StaffRole.OWNER, bill, {
          reason: 'Wrong bill',
        }).expect(200)
      ).body as Order;
      expect(
        (await movementsFor(reversed.number)).map((m) => [
          m.stockItemId,
          m.qty,
        ]),
      ).toEqual([
        [cola.stockItemId, -1],
        [cola.stockItemId, 1],
      ]);
    });

    it('keeps a Bar bill of bought drinks off the kitchen: no docket, straight to payment', async () => {
      const bill = await line(await open(), cola.id, 2);
      expect(bill).toMatchObject({ kitchenLines: 0, unsentChanges: false });

      const refused = await command(
        'confirm',
        StaffRole.BARTENDER,
        bill,
      ).expect(409);
      expect(messageOf(refused)).toBe(BAR_NO_DOCKETS_MESSAGE);
      await command('payment', StaffRole.BARTENDER, bill).expect(200);
    });

    it('hides a made drink’s Bar stock item from the Bar balances', async () => {
      const response = await request(server())
        .get('/api/v1/staff/stock/balances')
        .query({ location: StockLocation.BAR, q: tag })
        .set(auth(StaffRole.OWNER))
        .expect(200);
      const ids = (
        response.body as { data: { stockItemId: string }[] }
      ).data.map((row) => row.stockItemId);
      expect(ids).toContain(cola.stockItemId);
      expect(ids).not.toContain(cocktail.stockItemId);
    });
  });

  describe('comparison rules on drinks', () => {
    it('takes a rule for a made drink, and refuses one for a bought drink', async () => {
      const rule = await request(server())
        .put(`/api/v1/staff/kitchen-mappings/${cocktail.id}`)
        .set(auth(StaffRole.OWNER))
        .send({ lines: [{ stockItemId: syrupId, qty: 0.125 }] })
        .expect(200);
      expect(rule.body).toMatchObject({
        menuItemId: cocktail.id,
        lines: [expect.objectContaining({ stockItemId: syrupId, qty: 0.125 })],
      });

      const bought = await request(server())
        .put(`/api/v1/staff/kitchen-mappings/${cola.id}`)
        .set(auth(StaffRole.OWNER))
        .send({ lines: [{ stockItemId: syrupId, qty: 1 }] })
        .expect(400);
      expect([messageOf(bought)].flat()).toEqual([MAPPING_FOOD_MESSAGE]);
    });
  });

  describe('decimal quantities (correction #3)', () => {
    it('issues part of a pack, and three issues of 0.1 leave the ledger exact', async () => {
      for (let i = 0; i < 3; i++) {
        const issued = await request(server())
          .post('/api/v1/staff/stock/issues')
          .set(auth(StaffRole.STOREKEEPER))
          .set('Idempotency-Key', randomUUID())
          .send({
            location: StockLocation.KITCHEN,
            stockItemId: flourId,
            qty: 0.1,
          })
          .expect(201);
        expect(issued.body).toMatchObject({ packs: 0.1, units: 0.3 });
      }

      expect(await balance(flourId, StockLocation.STORE)).toBe(2.7);
      expect(await balance(flourId, StockLocation.KITCHEN)).toBe(0.9);

      for (const location of [StockLocation.STORE, StockLocation.KITCHEN]) {
        const sum = await prisma.stockMovement.aggregate({
          where: { stockItemId: flourId, location },
          _sum: { qty: true },
        });
        expect(sum._sum.qty?.toNumber()).toBe(await balance(flourId, location));
      }
    });
  });
});
