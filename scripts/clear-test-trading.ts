import type { Prisma, PrismaClient } from '../generated/cnc-client';
import {
  createSeedClient,
  createWritingSeedClient,
} from '../prisma/seed-client';

/**
 * Clears the test orders and waste before CNC trades for real (the founder's
 * opening fixes of 2026-12-30, #1: "Clear only orders, waste and similar test
 * activity records", and "Clearing must not change any stock quantity").
 *
 *   npm run db:clear:trading                 counts what would go, writes nothing
 *   npm run db:clear:trading -- --apply      clears it, in one transaction
 *
 * Run by the owner, before opening, after a backup and with the till closed. It is a command and not a migration because it deletes
 * records: a migration would run it again on every new database and could
 * not show the counts first.
 *
 * ## What goes
 *
 * - Orders: bills and their items, dockets, payments, cash counts, kitchen
 *   entries and closed kitchen days, online orders with their refunds,
 *   adjustments and checkouts, and the table sittings.
 * - Waste entries.
 * - What only described them: the approval limit's running totals, the
 *   customers' order notices, and pushes and emails still waiting to go out
 *   about them.
 *
 * ## What stays
 *
 * Stock: every balance, movement, count, request and purchase. The stock in
 * the app is the real stock, so this command cleared it once (2026-12-28) and
 * no longer can. The menu, stock items, recipes, vendors, assets and
 * maintenance, staff, attendance, tasks, settings, tables, customers and
 * their bookings. A guest still marked as seated is marked as finished, because the sitting
 * they were seated at is gone.
 *
 * History stays too: it is the record of who did what, and it will show
 * that these orders existed. Numbering carries on from the last number for
 * the same reason, so no new order can share a number with one in History.
 *
 * `scripts/cleanup-cnc-db.ts` is the wider reset, which also clears
 * customers, bookings, attendance, tasks and History.
 *
 * That is checked and not only said: every row of the `UNTOUCHED` tables,
 * staff and stock among them, is read before and after, in the same
 * transaction, and one difference puts everything back.
 *
 * The append-only trigger on `ApprovalLedger` is switched off inside the
 * transaction and back on before it commits, so a failure leaves it on and
 * every row in place.
 */

type Tx = Prisma.TransactionClient;

/** Cleared in this order: a row goes before the row it points at. */
export const CLEARED: readonly { table: string; where?: string }[] = [
  { table: 'OnlineRefund' },
  { table: 'OnlineAdjustment' },
  { table: 'OnlineOrder' },
  { table: 'Checkout' },
  { table: 'KitchenEntry' },
  { table: 'KitchenDayClosed' },
  { table: 'Docket' },
  { table: 'Payment' },
  { table: 'CashCount' },
  { table: 'OrderLine' },
  { table: 'Order' },
  // A table locked by staff ("Broken leg") stays locked.
  {
    table: 'TableSession',
    where: `NOT ("status" = 'LOCKED' AND "endedAt" IS NULL)`,
  },
  { table: 'WasteEntry' },
  { table: 'ApprovalLedger' },
  { table: 'CustomerNotification', where: `"kind" = 'ORDER'` },
  // Reception's arrivals and the task pushes are about records that stay.
  {
    table: 'PushMessage',
    where: `"status" = 'PENDING' AND "topic" !~ '^(reservation|arrival|arrivals|task):'`,
  },
  {
    table: 'OutboundMessage',
    where: `"status" = 'PENDING' AND "dedupeKey" ~ '^(online|checkout):'`,
  },
];

/** Read before and after: one difference and nothing is cleared. */
export const UNTOUCHED = [
  'Staff',
  'StaffCategory',
  'AttendanceRecord',
  'StockItem',
  'StockBalance',
  'StockMovement',
  'StockCount',
  'StockCountLine',
  'StockRequest',
  'Purchase',
  'PurchaseLine',
  'Vendor',
  'MenuCategory',
  'MenuItem',
  'KitchenMapping',
  'DiningTable',
  'Customer',
  'Settings',
] as const;

const APPEND_ONLY = [
  {
    table: 'ApprovalLedger',
    triggers: ['ApprovalLedger_append_only_row'],
  },
] as const;

export interface TradingCount {
  table: string;
  rows: number;
}

export interface TradingReport {
  counts: TradingCount[];
  /** Card payments Paystack took: clearing them here refunds nobody. */
  cardPayments: { count: number; totalKobo: number };
  /** Customers on the payment page right now. */
  payingNow: number;
}

const whereOf = (where: string | undefined) =>
  where === undefined ? '' : ` WHERE ${where}`;

async function countRows(
  client: Tx | PrismaClient,
  { table, where }: (typeof CLEARED)[number],
): Promise<number> {
  const [row] = await client.$queryRawUnsafe<{ rows: number }[]>(
    `SELECT count(*)::int AS rows FROM "${table}"${whereOf(where)}`,
  );

  return row.rows;
}

/** What would be cleared. Read-only. */
export async function reportTrading(
  client: Tx | PrismaClient,
): Promise<TradingReport> {
  const counts: TradingCount[] = [];

  for (const target of CLEARED) {
    counts.push({ table: target.table, rows: await countRows(client, target) });
  }

  const paid = await client.checkout.aggregate({
    where: { paidAt: { not: null } },
    _count: true,
    _sum: { totalKobo: true },
  });
  const payingNow = await client.checkout.count({
    where: { status: 'PENDING', expiresAt: { gt: new Date() } },
  });

  return {
    counts,
    cardPayments: {
      count: paid._count,
      totalKobo: paid._sum.totalKobo ?? 0,
    },
    payingNow,
  };
}

/** Said when a customer could be paying while the orders are cleared. */
export const PAYING_NOW_MESSAGE =
  'A customer has a payment open on the website. Clearing now would lose ' +
  'their order after they pay. Wait until it is paid or has expired, then ' +
  'run this again.';

/**
 * Clear it all, or nothing. Answers how many rows went from each table.
 */
export async function clearTrading(
  prisma: PrismaClient,
): Promise<TradingCount[]> {
  return prisma.$transaction(
    async (tx) => {
      // No order, payment or stock movement can start while these are held.
      await tx.$executeRawUnsafe(
        'LOCK TABLE "Checkout", "Order", "StockBalance", "StockMovement", ' +
          '"ApprovalLedger" IN ACCESS EXCLUSIVE MODE',
      );

      const untouched = await digests(tx);

      const { payingNow } = await reportTrading(tx);

      if (payingNow > 0) throw new Error(PAYING_NOW_MESSAGE);

      await setTriggers(tx, 'DISABLE');

      const cleared: TradingCount[] = [];

      for (const { table, where } of CLEARED) {
        cleared.push({
          table,
          rows: await tx.$executeRawUnsafe(
            `DELETE FROM "${table}"${whereOf(where)}`,
          ),
        });
      }

      await tx.reservation.updateMany({
        where: { status: 'CHECKED_IN' },
        data: { status: 'COMPLETED', version: { increment: 1 } },
      });

      await setTriggers(tx, 'ENABLE');

      for (const [table, digest] of await digests(tx)) {
        if (untouched.get(table) !== digest) {
          throw new Error(`${table} changed while this ran, and it must not.`);
        }
      }

      return cleared;
    },
    { maxWait: 30_000, timeout: 300_000 },
  );
}

/** The tables that must not change, each as one digest of all its rows. */
async function digests(tx: Tx): Promise<Map<string, string>> {
  const found = new Map<string, string>();

  for (const table of UNTOUCHED) {
    const [row] = await tx.$queryRawUnsafe<{ digest: string }[]>(
      `SELECT count(*) || ':' ||
        md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS "digest"
        FROM "${table}" t`,
    );

    found.set(table, row.digest);
  }

  return found;
}

async function setTriggers(tx: Tx, to: 'ENABLE' | 'DISABLE'): Promise<void> {
  for (const { table, triggers } of APPEND_ONLY) {
    for (const trigger of triggers) {
      await tx.$executeRawUnsafe(
        `ALTER TABLE "${table}" ${to} TRIGGER "${trigger}"`,
      );
    }
  }
}

const naira = (kobo: number) =>
  `N${(kobo / 100).toLocaleString('en-NG', { minimumFractionDigits: 2 })}`;

function print(counts: readonly TradingCount[]): void {
  for (const { table, rows } of counts) {
    if (rows > 0) console.log(`  ${table.padEnd(22)} ${rows}`);
  }
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const prisma = apply
    ? createWritingSeedClient(
        'CNC_SEED_CLEAR_ALLOW_REMOTE',
        process.env.CNC_SEED_CLEAR_ALLOW_REMOTE,
      )
    : createSeedClient();

  try {
    const report = await reportTrading(prisma);
    const total = report.counts.reduce((sum, { rows }) => sum + rows, 0);

    if (total === 0) {
      console.log('No orders or waste. Nothing to clear.');
      return;
    }

    console.log(apply ? 'Clearing:' : 'Would clear:');
    print(report.counts);

    if (report.cardPayments.count > 0) {
      console.log('');
      console.log(
        `${report.cardPayments.count} of these checkouts were paid by card ` +
          `through Paystack (${naira(report.cardPayments.totalKobo)}). ` +
          'Clearing them refunds nobody: refund any real payment first.',
      );
    }

    if (report.payingNow > 0) {
      console.log('');
      console.log(PAYING_NOW_MESSAGE);
    }

    if (!apply) {
      console.log('');
      console.log(
        'Nothing was written. Take a backup, close the till, then run it ' +
          'again with --apply.',
      );
      return;
    }

    const cleared = await clearTrading(prisma);
    const left = await reportTrading(prisma);
    const gone = cleared.reduce((sum, { rows }) => sum + rows, 0);

    console.log('');
    console.log(`Cleared ${gone} row(s).`);
    console.log(
      left.counts.every(({ rows }) => rows === 0)
        ? 'Checked: no orders or waste are left, and no staff, stock, menu ' +
            'or recipe record changed.'
        : 'Something was recorded while this ran. Run it again.',
    );
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error('Nothing was cleared.');
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
