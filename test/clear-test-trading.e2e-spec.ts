import { randomUUID } from 'node:crypto';
import {
  AuditActorKind,
  CheckoutSource,
  CheckoutStatus,
  CheckoutTiming,
  Department,
  Fulfilment,
  OrderStatus,
  type PrismaClient,
  ReservationSource,
  ReservationStatus,
  StaffRole,
  StockKind,
  StockLocation,
  StockMovementType,
  TableSessionStatus,
  WasteReason,
} from '../generated/cnc-client';
import { seedData } from '../prisma/data-seed';
import { createSeedClient } from '../prisma/seed-client';
import {
  CLEARED,
  clearTrading,
  PAYING_NOW_MESSAGE,
  reportTrading,
} from '../scripts/clear-test-trading';
import {
  createIsolatedDatabase,
  type IsolatedDatabase,
} from './isolated-database';

/**
 * `npm run db:clear:trading` against Postgres: what the report counts, that
 * every order and waste record goes, that stock, the menu, recipes, staff,
 * bookings and History stay, that the append-only triggers are back on, and
 * that it refuses while a customer is paying.
 *
 * Its own database, because it empties whole tables.
 */
describe('Clearing the test trading data (e2e)', () => {
  const originalUrl = process.env.CNC_DB_URL;
  const DAY = new Date('2026-12-28T00:00:00Z');

  let database: IsolatedDatabase;
  let prisma: PrismaClient;
  let staffId: string;
  let stockItemId: string;
  let reservationId: string;

  const kept = async () => ({
    menu: await prisma.menuItem.count(),
    stockItems: await prisma.stockItem.count(),
    recipes: await prisma.kitchenMapping.count(),
    tables: await prisma.diningTable.count(),
    staff: await prisma.staff.count(),
    bookings: await prisma.reservation.count(),
    history: await prisma.auditLog.count(),
    // The founder's opening fixes of 2026-12-30, #1: no quantity changes.
    balances: await prisma.stockBalance.findMany({ orderBy: { id: 'asc' } }),
    movements: await prisma.stockMovement.count(),
    purchases: await prisma.purchase.count(),
    accounts: await prisma.staff.findMany({ orderBy: { id: 'asc' } }),
    attendance: await prisma.attendanceRecord.count(),
    lockedTables: await prisma.tableSession.count({
      where: { status: TableSessionStatus.LOCKED },
    }),
  });

  const checkout = (
    status: CheckoutStatus,
    expiresAt: Date,
    orderId?: string,
  ) =>
    prisma.checkout.create({
      data: {
        orderId,
        reference: `cnc-order-${randomUUID()}`,
        source: CheckoutSource.WEB,
        status,
        expiresAt,
        lines: [],
        subtotalKobo: 500000,
        vatKobo: 0,
        deliveryKobo: 0,
        totalKobo: 500000,
        vatBps: 0,
        deliveryJosKobo: 0,
        deliveryOutsideKobo: 0,
        fulfilment: Fulfilment.PICKUP,
        contactName: 'Test',
        contactPhone: '08030000000',
        contactEmail: 'test@example.com',
        timing: CheckoutTiming.ASAP,
        timingText: 'As soon as possible',
        paidAt: status === CheckoutStatus.PAID ? new Date() : null,
        ipHash: 'test',
      },
    });

  beforeAll(async () => {
    database = await createIsolatedDatabase();
    process.env.CNC_DB_URL = database.url;
    prisma = createSeedClient();
    await seedData(prisma);

    const staff = await prisma.staff.create({
      data: {
        staffNo: 'CNC-S001',
        name: 'Test Manager',
        email: 'manager@example.com',
        role: StaffRole.MANAGER,
        passwordHash: 'test',
        qrToken: 'test',
        joinedOn: DAY,
      },
    });
    staffId = staff.id;

    const table = await prisma.diningTable.findFirstOrThrow();
    const dish = await prisma.menuItem.findFirstOrThrow({
      where: { department: Department.RESTAURANT },
    });
    const rice = await prisma.stockItem.create({
      data: {
        name: 'Test Rice',
        kind: StockKind.KITCHEN,
        unit: 'portions',
        pack: 'pack',
        factor: 1,
        minimum: 0,
      },
    });
    stockItemId = rice.id;

    await prisma.kitchenMapping.create({
      data: { menuItemId: dish.id, stockItemId, qty: 1 },
    });

    const reservation = await prisma.reservation.create({
      data: {
        number: 'RSV-000001',
        tableId: table.id,
        name: 'Ada',
        phone: '08031234567',
        businessDate: DAY,
        startMinutes: 19 * 60,
        party: 2,
        source: ReservationSource.RECEPTION,
        status: ReservationStatus.CHECKED_IN,
      },
    });
    reservationId = reservation.id;

    await prisma.tableSession.create({
      data: {
        tableId: table.id,
        status: TableSessionStatus.OCCUPIED,
        guest: 'Ada',
        party: 2,
        reservationId,
        openedById: staffId,
      },
    });
    // A table staff took out of use stays out of use.
    const broken = await prisma.diningTable.findFirstOrThrow({
      where: { id: { not: table.id } },
    });
    await prisma.tableSession.create({
      data: {
        tableId: broken.id,
        status: TableSessionStatus.LOCKED,
        note: 'Broken leg',
        openedById: staffId,
      },
    });

    const order = await prisma.order.create({
      data: {
        number: 'CNCR-000001',
        department: Department.RESTAURANT,
        label: 'Table 1',
        businessDate: DAY,
        status: OrderStatus.OPEN,
        vatBps: 0,
        serviceBps: 0,
        openedById: staffId,
        tableId: table.id,
        reservationId,
      },
    });
    await prisma.kitchenEntry.create({
      data: {
        docketRef: 'KOT-CNCR-000001',
        orderId: order.id,
        revision: 1,
        businessDate: DAY,
        lines: [],
        staffId,
      },
    });
    await prisma.wasteEntry.create({
      data: {
        number: 'W-000001',
        location: StockLocation.KITCHEN,
        stockItemId,
        qty: 1,
        reason: WasteReason.BURNT,
        valueKobo: 0,
        createdById: staffId,
      },
    });
    await prisma.stockBalance.create({
      data: { stockItemId, location: StockLocation.KITCHEN, qty: 5 },
    });
    await prisma.stockMovement.create({
      data: {
        stockItemId,
        location: StockLocation.KITCHEN,
        qty: 5,
        type: StockMovementType.STOCK_COUNT,
        ref: 'COUNT',
        staffId,
      },
    });
    await prisma.approvalLedger.create({
      data: {
        businessDate: DAY,
        staffId,
        amountKobo: 1000,
        action: 'waste.approve',
      },
    });
    await prisma.attendanceRecord.create({
      data: { staffId, businessDate: DAY, timeIn: new Date() },
    });
    await prisma.auditLog.create({
      data: {
        actorKind: AuditActorKind.STAFF,
        actorName: 'Test Manager',
        staffId,
        action: 'order.open',
        module: 'Orders',
        ref: order.number,
      },
    });
    await checkout(
      CheckoutStatus.PAID,
      new Date(Date.now() - 3_600_000),
      order.id,
    );
  }, 120_000);

  afterAll(async () => {
    await prisma?.$disconnect();

    if (originalUrl === undefined) delete process.env.CNC_DB_URL;
    else process.env.CNC_DB_URL = originalUrl;

    await database?.drop();
  }, 60_000);

  it('counts what would go, names card payments, and writes nothing', async () => {
    const before = await kept();
    const report = await reportTrading(prisma);
    const rows = Object.fromEntries(
      report.counts.map((count) => [count.table, count.rows]),
    );

    expect(rows).toMatchObject({
      Order: 1,
      KitchenEntry: 1,
      TableSession: 1,
      WasteEntry: 1,
      ApprovalLedger: 1,
      Checkout: 1,
    });
    expect(report.cardPayments).toEqual({ count: 1, totalKobo: 500000 });
    expect(await kept()).toEqual(before);
    expect(await prisma.order.count()).toBe(1);
  });

  it('refuses while a customer is on the payment page, leaving everything', async () => {
    const open = await checkout(
      CheckoutStatus.PENDING,
      new Date(Date.now() + 600_000),
    );

    await expect(clearTrading(prisma)).rejects.toThrow(PAYING_NOW_MESSAGE);
    expect(await prisma.order.count()).toBe(1);

    await prisma.checkout.delete({ where: { id: open.id } });
  });

  it('clears the orders and waste and keeps everything else, stock and staff included', async () => {
    const before = await kept();

    await clearTrading(prisma);

    const after = await reportTrading(prisma);
    expect(after.counts).toEqual(
      CLEARED.map(({ table }) => ({ table, rows: 0 })),
    );
    expect(await kept()).toEqual(before);
    // Their sitting is gone, so the guest is not left seated for ever.
    expect(
      await prisma.reservation.findUniqueOrThrow({
        where: { id: reservationId },
        select: { status: true },
      }),
    ).toEqual({ status: ReservationStatus.COMPLETED });
  });

  it('puts everything back when stock would change', async () => {
    const waste = await prisma.wasteEntry.create({
      data: {
        number: 'W-000002',
        location: StockLocation.KITCHEN,
        stockItemId,
        qty: 1,
        reason: WasteReason.BURNT,
        valueKobo: 0,
        createdById: staffId,
      },
    });
    // A trigger stands in for whatever might one day return stock on a delete.
    await prisma.$executeRawUnsafe(
      'CREATE FUNCTION clear_touch() RETURNS trigger LANGUAGE plpgsql AS ' +
        '$$ BEGIN UPDATE "StockBalance" SET "qty" = "qty" + 1; ' +
        'RETURN OLD; END $$',
    );
    await prisma.$executeRawUnsafe(
      'CREATE TRIGGER clear_touch BEFORE DELETE ON "WasteEntry" ' +
        'FOR EACH ROW EXECUTE FUNCTION clear_touch()',
    );

    const before = await kept();

    try {
      await expect(clearTrading(prisma)).rejects.toThrow(
        /StockBalance changed while this ran/,
      );
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER clear_touch ON "WasteEntry"; DROP FUNCTION clear_touch()',
      );
    }

    expect(await kept()).toEqual(before);
    await prisma.wasteEntry.delete({ where: { id: waste.id } });
  });

  it('leaves the append-only rules on, and running it again changes nothing', async () => {
    const cleared = await clearTrading(prisma);
    expect(cleared.every(({ rows }) => rows === 0)).toBe(true);

    await prisma.stockMovement.create({
      data: {
        stockItemId,
        location: StockLocation.KITCHEN,
        qty: 5,
        type: StockMovementType.STOCK_COUNT,
        ref: 'COUNT',
        staffId,
      },
    });
    await expect(prisma.stockMovement.deleteMany()).rejects.toThrow();
    await expect(prisma.auditLog.deleteMany()).rejects.toThrow();
  });
});
