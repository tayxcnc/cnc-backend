import {
  OrderStatus,
  type Prisma,
  ReservationStatus,
  TableSessionStatus,
} from '../../generated/cnc-client';
import type { AuditService } from '../audit/audit.service';
import { UNSETTLED_ORDER_STATUSES } from '../orders/order-rules';
import { readTable } from './reception-records';

/**
 * The founder's correction #9 of 2026-12-10: a table is released one hour
 * after all its bills are settled. "The hour allows for a guest who clears
 * the bill before finishing the meal, or who stays a while after paying."
 * Reception or a manager may release it sooner (`table.release`).
 *
 * Computed, not scheduled: a seating is due when the table has no Open or
 * awaiting-payment bill, at least one of its bills was settled at or after
 * the seating began, and the last such settlement is an hour old. The
 * reads (the floor, the website's plan, the bell) treat a due seating as
 * ended; each command that needs the table (`endDueSeating`, under the
 * table's lock) ends it, at the instant it became due, before it checks
 * anything. A walk-in seating with no bill yet never ends by itself: the
 * Free Table Reminder still asks about it.
 */
export const RELEASE_AFTER_SETTLE_MINUTES = 60;

/** The system actor an automatic release is recorded under. */
export const AUTO_RELEASE_ACTOR = 'Automatic release';

type Tx = Prisma.TransactionClient;

/** An open seating, as much of it as the rule reads. */
export interface OpenSeating {
  id: string;
  tableId: string;
  status: TableSessionStatus;
  since: Date;
}

/**
 * The open seatings among `seatings` that have ended by themselves at
 * `now`, each with the instant it did.
 */
export async function dueReleases(
  client: Pick<Tx, 'order'>,
  seatings: readonly OpenSeating[],
  now: Date,
): Promise<Map<string, Date>> {
  const due = new Map<string, Date>();
  const occupied = seatings.filter(
    (seating) => seating.status === TableSessionStatus.OCCUPIED,
  );

  if (occupied.length === 0) return due;

  const open = await client.order.findMany({
    where: {
      tableId: { in: occupied.map((seating) => seating.tableId) },
      status: { in: UNSETTLED_ORDER_STATUSES },
    },
    distinct: ['tableId'],
    select: { tableId: true },
  });
  const busy = new Set(open.map((row) => row.tableId));
  const candidates = occupied.filter((seating) => !busy.has(seating.tableId));

  if (candidates.length === 0) return due;

  const earliest = new Date(
    Math.min(...candidates.map((seating) => seating.since.getTime())),
  );
  const settled = await client.order.groupBy({
    by: ['tableId'],
    where: {
      tableId: { in: candidates.map((seating) => seating.tableId) },
      status: OrderStatus.SETTLED,
      settledAt: { gte: earliest },
    },
    _max: { settledAt: true },
  });
  const lastSettled = new Map(
    settled.map((row) => [row.tableId!, row._max.settledAt]),
  );

  for (const seating of candidates) {
    const last = lastSettled.get(seating.tableId);

    if (last === null || last === undefined) continue;
    if (last.getTime() < seating.since.getTime()) continue;

    const at = new Date(last.getTime() + RELEASE_AFTER_SETTLE_MINUTES * 60_000);

    if (at.getTime() <= now.getTime()) due.set(seating.id, at);
  }

  return due;
}

/**
 * End the table's open seating if it has ended by itself (`dueReleases`),
 * as `table.release` would: at the instant it became due, with no closer,
 * completing the table's Checked In bookings and recording the release
 * under `AUTO_RELEASE_ACTOR`. The caller holds the table's lock.
 */
export async function endDueSeating(
  tx: Tx,
  audit: AuditService,
  tableId: string,
  now: Date,
): Promise<void> {
  const open = await tx.tableSession.findFirst({
    where: { tableId, endedAt: null },
    select: {
      id: true,
      tableId: true,
      status: true,
      since: true,
      guest: true,
      party: true,
    },
  });

  if (open === null) return;

  const at = (await dueReleases(tx, [open], now)).get(open.id);

  if (at === undefined) return;

  await tx.tableSession.update({
    where: { id: open.id },
    data: { endedAt: at, version: { increment: 1 } },
  });

  const seated = await tx.reservation.findMany({
    where: { tableId, status: ReservationStatus.CHECKED_IN },
    orderBy: { id: 'asc' },
    select: { id: true },
  });

  for (const booking of seated) {
    await tx.reservation.update({
      where: { id: booking.id },
      data: {
        status: ReservationStatus.COMPLETED,
        version: { increment: 1 },
      },
    });
  }

  const table = await readTable(tx, tableId);

  await audit.record(
    {
      actor: { kind: 'SYSTEM', name: AUTO_RELEASE_ACTOR },
      action: 'table.release',
      ref: table!.ref,
      before: {
        sessionId: open.id,
        status: open.status,
        guest: open.guest,
        party: open.party,
      },
      after: { status: 'Available' },
    },
    tx,
  );
}
