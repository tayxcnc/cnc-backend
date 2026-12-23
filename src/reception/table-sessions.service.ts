import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Department,
  type Prisma,
  ReservationStatus,
  StaffRole,
  TableSessionStatus,
} from '../../generated/cnc-client';
import { AuditService, staffActor } from '../audit/audit.service';
import type { StaffPrincipal } from '../auth/staff-principal';
import { ROLE_REFUSED_MESSAGE, isManager } from '../auth/staff-roles';
import { formatIsoDate, parseIsoDate } from '../common/calendar-date';
import { watToday } from '../common/wat';
import { UNSETTLED_ORDER_STATUSES } from '../orders/order-rules';
import { CncPrismaService } from '../prisma/cnc-prisma.service';
import { claimVersion } from '../prisma/optimistic-version';
import type {
  FloorResponse,
  FloorTableResponse,
  TableReleaseResponse,
  TableSessionResponse,
} from './dto/reception.response';
import type {
  AllocateTableRequest,
  FloorQuery,
  ReleaseTableRequest,
} from './dto/table.request';
import {
  type StaffBellItem,
  freeTableReminderItem,
  isReminderDue,
  noShowReminderItem,
} from './free-table-reminder';
import {
  ALREADY_ALLOCATED_MESSAGE,
  LOCK_REASON_MESSAGE,
  NO_ALLOCATION_MESSAGE,
  SEAT_GUESTS_MESSAGE,
  TABLE_NOT_FOUND_MESSAGE,
  TABLE_RESERVED_MESSAGE,
  UNSETTLED_ORDERS_MESSAGE,
  VENUE_MESSAGE,
} from './reception-messages';
import {
  SESSION_COLUMNS,
  type TableInfo,
  isTableSessionClash,
  lockTables,
  readSession,
  readTable,
  sessionResponse,
} from './reception-records';
import {
  HOLDING_STATUSES,
  bookingWindow,
  clockText,
  floorStatus,
  instantWindow,
  neighbourDates,
  noShowReminderDue,
  tableRef,
  windowsOverlap,
} from './reservation-rules';
import { dueReleases, endDueSeating } from './table-release';

type Tx = Prisma.TransactionClient;

/**
 * The time (`HH:MM`) of the first Confirmed booking among `bookings` whose
 * hold has not begun at `now`, or null: the floor's "Booked at 19:00".
 * `bookings` come ordered by their time.
 */
function nextBookingTime(
  bookings: readonly {
    status: ReservationStatus;
    businessDate: Date;
    startMinutes: number;
  }[],
  now: Date,
): string | null {
  const next = bookings.find(
    (row) =>
      row.status === ReservationStatus.CONFIRMED &&
      bookingWindow(row.businessDate, row.startMinutes).start.getTime() >
        now.getTime(),
  );

  return next ? clockText(next.startMinutes) : null;
}

/** The hold end of the booking a seating came from, if it came from one. */
function bookingEndOf(
  bookings: readonly { id: string; businessDate: Date; startMinutes: number }[],
  reservationId: string | null,
): Date | null {
  const booking = bookings.find((row) => row.id === reservationId);

  return booking === undefined
    ? null
    : bookingWindow(booking.businessDate, booking.startMinutes).end;
}

/**
 * Table sessions (plan §4.5, §7.5; card C4-7): `table.allocate` (seat
 * walk-in guests, or lock a table), `table.release`, Reception's floor
 * read, and the Free Table Reminder.
 *
 * A table holds at most one open seating, by the partial unique index
 * `TableSession_tableId_key`. Every command here takes the table's
 * advisory lock first (`lockTables`), as the booking commands do, so the
 * demo's checks across bookings and seatings hold until the commit.
 * One thing ends a seating by itself: the hour after its bills are all
 * settled (the founder's correction #9, replacing D20 there;
 * `table-release.ts`). Otherwise the reminder only asks.
 */
@Injectable()
export class TableSessionsService {
  constructor(
    private readonly prisma: CncPrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * `table.allocate`, the demo's checks in its order after the request's
   * shape (the status is the request's):
   *
   * 1. the table exists and is in use (404);
   * 2. it has no open seating or lock (409);
   * 3. no Confirmed booking's 3-hour hold meets the walk-in's, taken from
   *    now (409; check the guests in, or resolve the booking, instead;
   *    the founder's correction #6: a 7pm booking no longer blocks lunch);
   * 4. Occupied: a guest and a party from 1 to the table's places; Locked:
   *    a reason (400).
   */
  async allocate(
    actor: StaffPrincipal,
    tableId: string,
    request: AllocateTableRequest,
    ipAddress: string,
  ): Promise<TableSessionResponse> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const now = new Date();

        await lockTables(tx, [tableId]);
        await endDueSeating(tx, this.audit, tableId, now);

        const table = await this.usableTable(tx, tableId);
        const open = await tx.tableSession.findFirst({
          where: { tableId, endedAt: null },
          select: { id: true },
        });

        if (open !== null)
          throw new ConflictException(ALREADY_ALLOCATED_MESSAGE);

        if (await this.bookingHoldsNow(tx, tableId, now))
          throw new ConflictException(TABLE_RESERVED_MESSAGE);

        const occupied = request.status === TableSessionStatus.OCCUPIED;
        const guest = request.guest ?? '';
        const party = request.party ?? 0;
        const note = request.note ?? '';

        if (occupied && (guest === '' || party < 1 || party > table.capacity)) {
          throw new BadRequestException(SEAT_GUESTS_MESSAGE);
        }

        if (!occupied && note === '') {
          throw new BadRequestException(LOCK_REASON_MESSAGE);
        }

        const session = await tx.tableSession.create({
          data: {
            tableId,
            status: request.status,
            guest: occupied ? guest : '',
            party: occupied ? party : 0,
            note: occupied ? '' : note,
            since: now,
            openedById: actor.id,
          },
          select: { id: true },
        });

        await this.audit.record(
          {
            actor: staffActor(actor),
            action: 'table.allocate',
            ref: table.ref,
            after: occupied
              ? { status: request.status, guest, party }
              : { status: request.status, note },
            ipAddress,
          },
          tx,
        );

        return readSession(tx, session.id, now);
      });
    } catch (error) {
      // Two allocations of one table at once: the table's lock makes the
      // check decide, and the index is the backstop for any other path.
      if (isTableSessionClash(error)) {
        throw new ConflictException(ALREADY_ALLOCATED_MESSAGE);
      }

      throw error;
    }
  }

  /**
   * `table.release`: end the named seating, refused while any bill on the
   * table is Open or awaiting payment, of any date (plan §7.1 step 6), and
   * complete the table's Checked In bookings (plan §7.5: "Release
   * completes the booking").
   */
  release(
    actor: StaffPrincipal,
    tableId: string,
    request: ReleaseTableRequest,
    ipAddress: string,
  ): Promise<TableReleaseResponse> {
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();

      await lockTables(tx, [tableId]);

      const table = await readTable(tx, tableId);

      if (table === null) throw new NotFoundException(TABLE_NOT_FOUND_MESSAGE);

      const open = await tx.tableSession.findFirst({
        where: { id: request.sessionId, tableId, endedAt: null },
        select: { id: true },
      });

      if (open === null) throw new ConflictException(NO_ALLOCATION_MESSAGE);

      await claimVersion(tx, {
        table: 'TableSession',
        id: open.id,
        version: request.version,
        notFound: NO_ALLOCATION_MESSAGE,
      });

      const session = await tx.tableSession.findUniqueOrThrow({
        where: { id: open.id },
        select: SESSION_COLUMNS,
      });
      const unsettled = await tx.order.count({
        where: { tableId, status: { in: UNSETTLED_ORDER_STATUSES } },
      });

      if (unsettled > 0) throw new ConflictException(UNSETTLED_ORDERS_MESSAGE);

      await tx.tableSession.update({
        where: { id: open.id },
        data: { endedAt: now, closedById: actor.id },
      });

      const seated = await tx.reservation.findMany({
        where: { tableId, status: ReservationStatus.CHECKED_IN },
        orderBy: { id: 'asc' },
        select: { id: true, number: true },
      });

      // A booking another device holds is now Completed under it: its
      // version moves, so that device's next write is told to refresh.
      for (const booking of seated) {
        await tx.reservation.update({
          where: { id: booking.id },
          data: {
            status: ReservationStatus.COMPLETED,
            version: { increment: 1 },
          },
        });
      }

      await this.audit.record(
        {
          actor: staffActor(actor),
          action: 'table.release',
          ref: table.ref,
          // `sessionId` (never described, `audit-sentences.ts`) ties the row
          // to its seating, so the audit read can withhold the guest's name
          // once the booking it came from belongs to a deleted account
          // (Q36; `AuditQueryService.deletedCustomersRows`).
          before:
            session.status === TableSessionStatus.OCCUPIED
              ? {
                  sessionId: open.id,
                  status: session.status,
                  guest: session.guest,
                  party: session.party,
                }
              : {
                  sessionId: open.id,
                  status: session.status,
                  note: session.note,
                },
          after: { status: 'Available' },
          ipAddress,
        },
        tx,
      );

      return {
        session: await readSession(tx, open.id, now),
        completedReservations: seated.map((booking) => booking.number),
      };
    });
  }

  /**
   * `GET /staff/floor?venue&date` (plan §5.4, §6.1): every table in use,
   * with its status for the date, its open seating or lock, the date's
   * Confirmed and Checked In bookings, and its unsettled bills of any
   * date.
   *
   * Reception and managers read any date with the guests' contacts. The
   * Point of Sale roles read today only, without a phone or an email, and
   * a Bartender sees Bar bills only.
   */
  async floor(
    actor: StaffPrincipal,
    query: FloorQuery,
  ): Promise<FloorResponse> {
    const now = new Date();
    const today = formatIsoDate(watToday(now));
    const date = query.date ?? today;
    const reception =
      isManager(actor.role) || actor.role === StaffRole.RECEPTION;

    if (!reception && date !== today) {
      throw new ForbiddenException(ROLE_REFUSED_MESSAGE);
    }

    let venueId: string | undefined;

    if (query.venue !== undefined) {
      const venue = await this.prisma.venue.findUnique({
        where: { slug: query.venue },
        select: { id: true },
      });

      if (venue === null) throw new BadRequestException(VENUE_MESSAGE);

      venueId = venue.id;
    }

    const venues = await this.prisma.venue.findMany({
      where: venueId === undefined ? {} : { id: venueId },
      orderBy: [{ sort: 'asc' }, { slug: 'asc' }],
      select: { id: true, slug: true, staffName: true },
    });
    const tables = await this.prisma.diningTable.findMany({
      where: { venueId: { in: venues.map((venue) => venue.id) }, active: true },
      orderBy: [{ code: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        venueId: true,
        code: true,
        name: true,
        kind: true,
        capacity: true,
      },
    });
    const tableIds = tables.map((table) => table.id);
    const open = await this.prisma.tableSession.findMany({
      where: { tableId: { in: tableIds }, endedAt: null },
      select: { ...SESSION_COLUMNS, openedBy: { select: { name: true } } },
    });
    // A seating whose bills were all settled an hour ago has ended by
    // itself (#9); the next command at the table writes the end.
    const released = await dueReleases(this.prisma, open, now);
    const sessions = open.filter((row) => !released.has(row.id));
    const bookings = await this.prisma.reservation.findMany({
      where: {
        tableId: { in: tableIds },
        businessDate: parseIsoDate(date)!,
        status: { in: HOLDING_STATUSES },
      },
      orderBy: [{ startMinutes: 'asc' }, { createdAt: 'asc' }],
    });
    const seatedBookings = await this.prisma.reservation.findMany({
      where: {
        id: {
          in: sessions.flatMap((row) =>
            row.reservationId === null ? [] : [row.reservationId],
          ),
        },
      },
      select: { id: true, businessDate: true, startMinutes: true },
    });
    const holdingNow =
      date === today
        ? await this.prisma.reservation.findMany({
            where: {
              tableId: { in: tableIds },
              businessDate: { in: neighbourDates(watToday(now)) },
              status: ReservationStatus.CONFIRMED,
            },
            select: { tableId: true, businessDate: true, startMinutes: true },
          })
        : [];
    const walkIn = instantWindow(now);
    const unsettled = await this.prisma.order.findMany({
      where: {
        tableId: { in: tableIds },
        status: { in: UNSETTLED_ORDER_STATUSES },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        number: true,
        tableId: true,
        department: true,
        businessDate: true,
        status: true,
        payments: {
          where: { reversed: false, amountKobo: { gt: 0 } },
          select: { id: true },
          take: 1,
        },
      },
    });
    // A Bartender sees Bar bills only; any bill still makes the table
    // Occupied (#9).
    const orders =
      actor.role === StaffRole.BARTENDER
        ? unsettled.filter((row) => row.department === Department.BAR)
        : unsettled;
    const { freeTableReminderMinutes } =
      await this.prisma.settings.findUniqueOrThrow({
        where: { singleton: true },
        select: { freeTableReminderMinutes: true },
      });
    const venueById = new Map(venues.map((venue) => [venue.id, venue]));
    const ordered = [...tables].sort(
      (a, b) =>
        venues.indexOf(venueById.get(a.venueId)!) -
        venues.indexOf(venueById.get(b.venueId)!),
    );

    const rows: FloorTableResponse[] = ordered.map((table) => {
      const venue = venueById.get(table.venueId)!;
      const ref = tableRef(venue.staffName, table.code);
      const session = sessions.find((row) => row.tableId === table.id) ?? null;
      const held = bookings.filter((row) => row.tableId === table.id);

      return {
        id: table.id,
        ref,
        code: table.code,
        name: table.name,
        kind: table.kind,
        capacity: table.capacity,
        venueSlug: venue.slug,
        venueName: venue.staffName,
        status: floorStatus({
          session: session?.status ?? null,
          isToday: date === today,
          // Today: a booking whose hold meets a walk-in's from now, the
          // test `table.allocate` refuses on (#6). Another date: any.
          booked:
            date === today
              ? holdingNow.some(
                  (row) =>
                    row.tableId === table.id &&
                    windowsOverlap(
                      bookingWindow(row.businessDate, row.startMinutes),
                      walkIn,
                    ),
                )
              : held.length > 0,
          billOpen: unsettled.some((row) => row.tableId === table.id),
        }),
        // The table is free for walk-ins until its booking's time; Reception
        // sees that time beside it (the founder's fixes of 2026-12-18).
        nextBookingTime: nextBookingTime(held, now),
        session:
          session === null
            ? null
            : sessionResponse(
                session,
                { ref, name: table.name },
                session.openedBy.name,
                freeTableReminderMinutes,
                now,
                bookingEndOf(seatedBookings, session.reservationId),
              ),
        reservations: held.map((row) => ({
          id: row.id,
          number: row.number,
          name: row.name,
          phone: reception ? row.phone : null,
          email: reception ? row.email : null,
          time: clockText(row.startMinutes),
          party: row.party,
          status: row.status,
          note: row.note,
          depositKobo: row.depositKobo,
          depositUsedKobo: row.depositUsedKobo,
          version: row.version,
        })),
        orders: orders
          .filter((row) => row.tableId === table.id)
          .map((row) => ({
            id: row.id,
            number: row.number,
            department: row.department,
            businessDate: formatIsoDate(row.businessDate),
            status: row.status,
            partPaid: row.payments.length > 0,
          })),
      };
    });

    return { businessDate: date, freeTableReminderMinutes, tables: rows };
  }

  /**
   * The Free Table Reminder items due now (plan §9.1), oldest seating
   * first, then the no-show reminders (#6). For the bell of Reception and
   * managers; no alert switch, as in the demo.
   */
  async freeTableReminders(now: Date): Promise<StaffBellItem[]> {
    return [
      ...(await this.seatingsDueReminder(now)).map((seating) =>
        freeTableReminderItem(seating, now),
      ),
      ...(await this.noShowReminders(now)),
    ];
  }

  /**
   * The seatings the Free Table Reminder asks about now, oldest first: the
   * bell's items (`freeTableReminders`) and the push sweep's (C10, PS12)
   * come from this one read, so the two never disagree on what is due.
   *
   * Guests seated from a booking are due when its 3 hours have passed
   * (#6), anyone else `freeTableReminderMinutes` after they sat down. A
   * seating that has ended by itself (#9) is not asked about.
   */
  async seatingsDueReminder(now: Date): Promise<
    {
      tableId: string;
      tableName: string;
      guest: string;
      since: Date;
      bookedTime: string | null;
    }[]
  > {
    const { freeTableReminderMinutes } =
      await this.prisma.settings.findUniqueOrThrow({
        where: { singleton: true },
        select: { freeTableReminderMinutes: true },
      });
    // Every open seating: one per table at most, so a few dozen rows.
    const open = await this.prisma.tableSession.findMany({
      where: { status: TableSessionStatus.OCCUPIED, endedAt: null },
      orderBy: [{ since: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        tableId: true,
        status: true,
        guest: true,
        since: true,
        reservationId: true,
        table: { select: { name: true } },
        reservation: { select: { businessDate: true, startMinutes: true } },
      },
    });
    const released = await dueReleases(this.prisma, open, now);

    return open
      .filter((row) => !released.has(row.id))
      .filter((row) =>
        isReminderDue(
          row.since,
          now,
          freeTableReminderMinutes,
          row.reservation === null
            ? null
            : bookingWindow(
                row.reservation.businessDate,
                row.reservation.startMinutes,
              ).end,
        ),
      )
      .map((row) => ({
        tableId: row.tableId,
        tableName: row.table.name,
        guest: row.guest,
        since: row.since,
        bookedTime:
          row.reservation === null
            ? null
            : clockText(row.reservation.startMinutes),
      }));
  }

  /**
   * The no-show reminders due now (#6): every Confirmed booking an hour or
   * more past its time, earliest first. Yesterday's are read too, so a
   * late booking's reminder outlives midnight until someone resolves it.
   */
  async noShowReminders(now: Date): Promise<StaffBellItem[]> {
    const today = watToday(now);
    const bookings = await this.prisma.reservation.findMany({
      where: {
        status: ReservationStatus.CONFIRMED,
        businessDate: { in: neighbourDates(today).slice(0, 2) },
      },
      orderBy: [
        { businessDate: 'asc' },
        { startMinutes: 'asc' },
        { id: 'asc' },
      ],
      select: {
        id: true,
        number: true,
        name: true,
        businessDate: true,
        startMinutes: true,
        table: { select: { name: true } },
      },
    });

    return bookings
      .filter((row) =>
        noShowReminderDue(row.businessDate, row.startMinutes, now),
      )
      .map((row) =>
        noShowReminderItem({
          id: row.id,
          number: row.number,
          name: row.name,
          time: clockText(row.startMinutes),
          tableName: row.table.name,
        }),
      );
  }

  /**
   * Whether a Confirmed booking's hold has begun and not ended at `now`
   * (`instantWindow`): what refuses a walk-in, and what the floor shows
   * today as Reserved. Before the booking's time the table is free for
   * walk-ins (the founder's fixes of 2026-12-18). A Checked In booking has
   * its own seating.
   */
  private async bookingHoldsNow(
    client: Pick<Tx, 'reservation'>,
    tableId: string,
    now: Date,
  ): Promise<boolean> {
    const bookings = await client.reservation.findMany({
      where: {
        tableId,
        businessDate: { in: neighbourDates(watToday(now)) },
        status: ReservationStatus.CONFIRMED,
      },
      select: { businessDate: true, startMinutes: true },
    });
    const walkIn = instantWindow(now);

    return bookings.some((row) =>
      windowsOverlap(bookingWindow(row.businessDate, row.startMinutes), walkIn),
    );
  }

  /** A table that exists and is in use, else "Table not found." (404). */
  private async usableTable(tx: Tx, id: string): Promise<TableInfo> {
    const table = await readTable(tx, id);

    if (table === null || !table.active) {
      throw new NotFoundException(TABLE_NOT_FOUND_MESSAGE);
    }

    return table;
  }
}
