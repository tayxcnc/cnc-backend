import {
  type Prisma,
  ReservationStatus,
  TableSessionStatus,
} from '../../generated/cnc-client';
import { watToday } from '../common/wat';
import { UNSETTLED_ORDER_STATUSES } from '../orders/order-rules';
import {
  type FloorStatus,
  type HoldWindow,
  bookingWindow,
  floorStatus,
  instantWindow,
  neighbourDates,
  seatedWindow,
  windowsOverlap,
} from './reservation-rules';
import { dueReleases } from './table-release';

type Client = Pick<
  Prisma.TransactionClient,
  'tableSession' | 'reservation' | 'order'
>;

/**
 * Each table's status at an instant, by the floor's rule (`floorStatus`)
 * with the founder's corrections of 2026-12-10 applied:
 *
 * - #9: a seating that has ended by itself does not count, and an Open or
 *   awaiting-payment bill makes the table Occupied;
 * - #6: Reserved only while a Confirmed booking's 3-hour hold meets
 *   `window`. Today's floor, the overview and the website without a time
 *   use the instant now (`instantWindow`, the founder's fixes of
 *   2026-12-18: the table is locked from the booking's time, not 3 hours
 *   before it), the test `table.allocate` refuses on; the website with an
 *   arrival time uses
 *   that booking's own hold, and then guests seated now count only if
 *   they are taken to stay into it.
 *
 * `today` is false for another date's plan: then nothing seated counts and
 * any booking that date reserves the table, as before.
 */
export async function tableStatuses(
  client: Client,
  tableIds: readonly string[],
  input: {
    now: Date;
    businessDate: Date;
    /** The arrival the website asked about, or null. */
    window: HoldWindow | null;
  },
): Promise<Map<string, FloorStatus>> {
  const { now, businessDate } = input;
  const isToday = businessDate.getTime() === watToday(now).getTime();
  const open = await client.tableSession.findMany({
    where: { tableId: { in: [...tableIds] }, endedAt: null },
    select: { id: true, tableId: true, status: true, since: true },
  });
  const released = await dueReleases(client, open, now);
  const sessions = open.filter((row) => !released.has(row.id));
  const window = input.window ?? (isToday ? instantWindow(now) : null);
  const bookings = await client.reservation.findMany({
    where: {
      tableId: { in: [...tableIds] },
      businessDate:
        window === null ? businessDate : { in: neighbourDates(businessDate) },
      status:
        window === null
          ? { in: [ReservationStatus.CONFIRMED, ReservationStatus.CHECKED_IN] }
          : ReservationStatus.CONFIRMED,
    },
    select: { tableId: true, businessDate: true, startMinutes: true },
  });
  const bills = isToday
    ? await client.order.findMany({
        where: {
          tableId: { in: [...tableIds] },
          status: { in: UNSETTLED_ORDER_STATUSES },
        },
        distinct: ['tableId'],
        select: { tableId: true },
      })
    : [];
  const billTables = new Set(bills.map((row) => row.tableId));
  const statuses = new Map<string, FloorStatus>();

  for (const tableId of tableIds) {
    const session = sessions.find((row) => row.tableId === tableId) ?? null;
    const held = bookings.filter((row) => row.tableId === tableId);
    // Asked about a later arrival today: guests seated now hold it only if
    // they are taken to stay into that arrival's hold.
    const seatedCounts =
      session === null ||
      session.status !== TableSessionStatus.OCCUPIED ||
      input.window === null ||
      windowsOverlap(seatedWindow(session.since, now), input.window);

    statuses.set(
      tableId,
      floorStatus({
        session: seatedCounts ? (session?.status ?? null) : null,
        isToday,
        booked:
          window === null
            ? held.length > 0
            : held.some((row) =>
                windowsOverlap(
                  bookingWindow(row.businessDate, row.startMinutes),
                  window,
                ),
              ),
        billOpen: billTables.has(tableId) && input.window === null,
      }),
    );
  }

  return statuses;
}
