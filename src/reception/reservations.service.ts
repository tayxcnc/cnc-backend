import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  type Prisma,
  ReservationSource,
  ReservationStatus,
  StaffRole,
  TableSessionStatus,
} from '../../generated/cnc-client';
import {
  type AuditActor,
  AuditService,
  staffActor,
} from '../audit/audit.service';
import type { StaffPrincipal } from '../auth/staff-principal';
import { formatIsoDate, parseIsoDate } from '../common/calendar-date';
import {
  DEFAULT_PAGE,
  DEFAULT_PAGE_SIZE,
} from '../common/dto/pagination.query';
import { watToday } from '../common/wat';
import { lockCustomerEmail } from '../customers/customer-email-lock';
import { CncPrismaService } from '../prisma/cnc-prisma.service';
import { asId, asRoomName, watTimeLabel } from '../push/push-input-types';
import { PushQueueService, type PushTopics } from '../push/push-queue.service';
import { verifiedCustomerId } from './customer-link';
import { ReservationMail } from './reservation-mail';
import { isExclusionViolation } from '../prisma/exclusion-violation';
import { claimVersion } from '../prisma/optimistic-version';
import { drawNumber } from '../prisma/sequences';
import type {
  ChangeReservationRequest,
  CreateReservationRequest,
  ReservationListQuery,
} from './dto/reservation.request';
import type {
  CheckInResponse,
  ReservationPageResponse,
  ReservationResponse,
} from './dto/reception.response';
import {
  ALREADY_RESERVED_MESSAGE,
  CANCEL_CONFIRMED_MESSAGE,
  CANCEL_TIME_MESSAGE,
  CAPACITY_MESSAGE,
  CHANGE_CONFIRMED_MESSAGE,
  CHECKIN_ALLOCATED_MESSAGE,
  CHECKIN_CONFIRMED_MESSAGE,
  CHECKIN_DATE_MESSAGE,
  GUESTS_SEATED_MESSAGE,
  NOSHOW_CONFIRMED_MESSAGE,
  NOSHOW_TIME_MESSAGE,
  RESERVATION_NOT_FOUND_MESSAGE,
  TABLE_LOCKED_MESSAGE,
  TAKEN_ONLINE_MESSAGE,
} from './reception-messages';
import {
  RESERVATION_COLUMNS,
  type TableInfo,
  isTableSessionClash,
  lockTables,
  readReservation,
  readSession,
  readTable,
  reservationResponse,
} from './reception-records';
import {
  HOLDING_STATUSES,
  arrivalProblem,
  bigPartyProblem,
  bookingStart,
  bookingHoldsAt,
  bookingWindow,
  clockMinutes,
  clockText,
  guestPhone,
  initialReminderStamp,
  neighbourDates,
  seatedWindow,
  tableRef,
  windowsOverlap,
} from './reservation-rules';
import { dueReleases, endDueSeating } from './table-release';

type Tx = Prisma.TransactionClient;

/**
 * One booking as `book` takes it, whatever the channel: Reception now, the
 * website and the app with C6-5 (plan §7.5: "Website, app and Reception
 * all run one command").
 */
export interface BookingInput {
  actor: AuditActor;
  source: ReservationSource;
  /**
   * The signed-in customer (an app booking), or null: the booking then
   * links only to a customer with the same verified email or phone (Q35).
   */
  customerId: string | null;
  name: string;
  phone: string;
  email: string;
  tableId: string;
  businessDate: string;
  time: string;
  party: number;
  note: string;
  ipAddress: string;
  /**
   * The hashed client address of a website or app booking, which the
   * stored booking caps count (`assertOnlineBookingCaps`); null for
   * Reception's.
   */
  ipHash: string | null;
}

/**
 * Reservations (plan §4.5, §7.5; card C4-7): `reservation.create`,
 * `checkin`, `cancel`, `noshow` and the new `change`, and Reception's
 * reads.
 *
 * A booking holds its table from 30 minutes before its time (the founder's
 * new fixes of 2026-12-28) to 3 hours after it (correction #6 of 2026-12-10,
 * replacing D20's whole date). `assertTableFree` decides it under the
 * table's lock; the exclusion constraint `Reservation_tableId_window_excl`
 * is behind it, and its refusal maps to the same sentence.
 * Nothing ends a hold early but staff; an hour after its time an
 * unresolved booking is put on Reception's bell (`noShowReminders`).
 *
 * **Web push (C10).** A booking made for today, from any channel, or a
 * change that moves one onto today, tells Reception's devices (PS10,
 * `queueArrivalToday`): the 09:00 digest (PS11) has already gone. The
 * guest's own pushes (PC6 to PC8) ride the booking messages
 * (`ReservationMail`).
 */
@Injectable()
export class ReservationsService {
  constructor(
    private readonly prisma: CncPrismaService,
    private readonly audit: AuditService,
    private readonly mail: ReservationMail,
    private readonly push: PushQueueService,
  ) {}

  /**
   * `reservation.create` from Reception, inside the idempotency service's
   * transaction (A9: a retried booking replays the first instead of
   * booking twice). `pushes` collects what to dispatch after the commit
   * (`sendConfirmation`).
   */
  create(
    tx: Tx,
    actor: StaffPrincipal,
    request: CreateReservationRequest,
    ipAddress: string,
    pushes: PushTopics = [],
  ): Promise<ReservationResponse> {
    return this.book(
      tx,
      {
        actor: staffActor(actor),
        source: ReservationSource.RECEPTION,
        customerId: null,
        name: request.name,
        phone: request.phone,
        email: request.email,
        tableId: request.tableId,
        businessDate: request.businessDate,
        time: request.time,
        party: request.party,
        note: request.note ?? '',
        ipAddress,
        ipHash: null,
      },
      pushes,
    );
  }

  /**
   * The one booking command, the demo's `reservation.create` in its order
   * after the request's own shape:
   *
   * 1. the table exists and is in use, the party is not a large group for
   *    an online booking (the website's note), and the party fits the
   *    table's places (400);
   * 2. the arrival is in the future, on an open day, within the hours,
   *    and online on the arrival grid (400; `arrivalProblem`);
   * 3. no Confirmed or Checked In booking's 3-hour hold meets this one's
   *    (409);
   * 4. the table is not Locked (409);
   * 5. no guests seated at it now are taken to stay into this booking's
   *    hold (409; `seatedWindow`).
   *
   * The table's lock is taken first, so 3 to 5 hold until the commit.
   * A booking for today adds Reception's push (PS10) to `pushes`.
   */
  async book(
    tx: Tx,
    input: BookingInput,
    pushes: PushTopics = [],
  ): Promise<ReservationResponse> {
    const now = new Date();
    const businessDate = parseIsoDate(input.businessDate)!;
    const startMinutes = clockMinutes(input.time)!;

    await lockTables(tx, [input.tableId]);

    const table = await this.bookableTable(tx, input.tableId);
    const bigParty = bigPartyProblem(input.source, input.party, table.bigParty);

    if (bigParty !== null) throw new BadRequestException(bigParty);
    if (input.party > table.capacity) {
      throw new BadRequestException(CAPACITY_MESSAGE);
    }

    await this.assertArrival(tx, input.source, businessDate, startMinutes, now);

    const holds = holdMessages(input.source);

    await endDueSeating(tx, this.audit, table.id, now);
    await this.assertTableFree(
      tx,
      table.id,
      businessDate,
      startMinutes,
      null,
      holds,
      now,
    );

    const phone = guestPhone(input.phone);
    // A signed-in customer's booking is theirs; any other (Reception's, a
    // website guest's) links only to a verified exact match (Q35, A15).
    const customerId =
      input.customerId ?? (await verifiedCustomerId(tx, input.email, phone));
    const number = await drawNumber(tx, 'reservation');

    const row = await insertOrClash(
      () =>
        tx.reservation.create({
          data: {
            // On the service's clock (A11): the stored booking caps count
            // creation times against it.
            createdAt: now,
            number,
            tableId: table.id,
            customerId,
            name: input.name,
            phone,
            email: input.email,
            businessDate,
            startMinutes,
            party: input.party,
            source: input.source,
            note: input.note,
            // The guest's own words, the only note they are shown; a
            // Reception note is staff's (*Bookings from the website and the
            // app*).
            guestNote:
              input.source === ReservationSource.RECEPTION ? '' : input.note,
            ipHash: input.ipHash,
            // Q32: no reminder for a booking made under 24 hours ahead.
            reminderSentAt: initialReminderStamp(
              businessDate,
              startMinutes,
              now,
            ),
          },
          select: RESERVATION_COLUMNS,
        }),
      holds.booked,
    );

    await this.audit.record(
      {
        actor: input.actor,
        action: 'reservation.create',
        ref: number,
        // Which screen a guest booked from; Reception's rows stay as C4
        // wrote them, with the staff member as the actor.
        channel:
          input.source === ReservationSource.RECEPTION ? null : input.source,
        after: {
          table: table.ref,
          businessDate: input.businessDate,
          time: input.time,
          party: input.party,
          name: input.name,
          phone,
          email: input.email,
          // A blank note would read "Note: blank." in the history.
          ...(input.note === '' ? {} : { note: input.note }),
          source: input.source,
        },
        ipAddress: input.ipAddress,
      },
      tx,
    );

    // The confirmation, to the email given whatever the channel (plan
    // §9.2, Q31); sent after the commit by `sendConfirmation`.
    await this.mail.enqueue(tx, 'confirmed', row.id);

    pushes.push(
      await this.queueArrivalToday(
        tx,
        row.id,
        now,
        input.actor.kind === 'STAFF' ? [input.actor.staff.id] : [],
      ),
    );

    return reservationResponse(row, table);
  }

  /**
   * Send a booking's confirmation once `book`'s transaction has committed,
   * with its pushes (the guest's, and `pushes`, Reception's). Safe after a
   * replayed create: a sent message is not sent again.
   */
  sendConfirmation(
    reservationId: string,
    pushes: PushTopics = [],
  ): Promise<void> {
    return this.mail.dispatch(`reservation:${reservationId}:confirmed`, {
      alsoPush: pushes,
    });
  }

  /**
   * Tell Reception's devices of a booking that is for today (C10, PS10):
   * made today, or just moved onto today, from any channel. The 09:00
   * digest (PS11) has gone by then, so a same-day booking would otherwise
   * reach nobody's phone. No guest name: the party, the time and the room.
   * Answers the topic, or null when the booking is not for today or
   * nothing was queued. `except` is whoever made it.
   */
  async queueArrivalToday(
    tx: Tx,
    reservationId: string,
    now: Date,
    except: string[],
  ): Promise<string | null> {
    const row = await tx.reservation.findUniqueOrThrow({
      where: { id: reservationId },
      select: {
        id: true,
        version: true,
        party: true,
        businessDate: true,
        startMinutes: true,
        table: { select: { venue: { select: { staffName: true } } } },
      },
    });

    if (formatIsoDate(row.businessDate) !== today(now)) return null;

    return this.push.enqueueStaff(
      tx,
      'reservation.today',
      () => ({
        reservationId: asId(row.id),
        version: row.version,
        party: row.party,
        time: watTimeLabel(row.startMinutes),
        room: asRoomName(row.table.venue.staffName),
        startsAt: bookingStart(row.businessDate, row.startMinutes),
      }),
      { roles: [StaffRole.RECEPTION], except },
    );
  }

  /**
   * `reservation.checkin`: a Confirmed booking, on its own date, at a
   * table with no seating or lock, becomes Checked In and opens an
   * Occupied seating for the booked guests (plan §7.5). A seating a bill
   * opened (#9) is taken over instead. The table's lock
   * is taken before the booking's version is claimed, as every table
   * command takes them.
   */
  async checkIn(
    actor: StaffPrincipal,
    id: string,
    version: number,
    ipAddress: string,
  ): Promise<CheckInResponse> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const now = new Date();
        const row = await this.claim(tx, id, version, true);

        if (row.status !== ReservationStatus.CONFIRMED) {
          throw new ConflictException(CHECKIN_CONFIRMED_MESSAGE);
        }

        if (formatIsoDate(row.businessDate) !== today(now)) {
          throw new ConflictException(CHECKIN_DATE_MESSAGE);
        }

        await endDueSeating(tx, this.audit, row.tableId, now);

        const seated = await tx.tableSession.findFirst({
          where: { tableId: row.tableId, endedAt: null },
          select: {
            id: true,
            status: true,
            fromBill: true,
            reservationId: true,
          },
        });
        // A bill opened before the guests were checked in has seated the
        // table (#9): they are the booked guests, so the seating becomes
        // theirs rather than refusing them.
        const takeOver =
          seated !== null &&
          seated.fromBill &&
          seated.status === TableSessionStatus.OCCUPIED &&
          seated.reservationId === null;

        if (seated !== null && !takeOver) {
          throw new ConflictException(CHECKIN_ALLOCATED_MESSAGE);
        }

        await tx.reservation.update({
          where: { id },
          data: { status: ReservationStatus.CHECKED_IN },
        });

        const session = takeOver
          ? await tx.tableSession.update({
              where: { id: seated.id },
              data: {
                guest: row.name,
                party: row.party,
                reservationId: id,
                version: { increment: 1 },
              },
              select: { id: true },
            })
          : await tx.tableSession.create({
              data: {
                tableId: row.tableId,
                status: TableSessionStatus.OCCUPIED,
                guest: row.name,
                party: row.party,
                since: now,
                reservationId: id,
                openedById: actor.id,
              },
              select: { id: true },
            });

        await this.audit.record(
          {
            actor: staffActor(actor),
            action: 'reservation.checkin',
            ref: row.number,
            before: { status: ReservationStatus.CONFIRMED },
            after: { status: ReservationStatus.CHECKED_IN },
            ipAddress,
          },
          tx,
        );

        return {
          reservation: await readReservation(tx, id),
          session: await readSession(tx, session.id, now),
        };
      });
    } catch (error) {
      // The table's lock makes the check above decide; the index is the
      // backstop for a seating written by any other path.
      if (isTableSessionClash(error)) {
        throw new ConflictException(CHECKIN_ALLOCATED_MESSAGE);
      }

      throw error;
    }
  }

  /**
   * `reservation.cancel`: a Confirmed booking, before its time, becomes
   * Cancelled and frees the table for the date (plan §7.5). No deposit is
   * taken at launch (D38), so there is nothing to refund.
   */
  async cancel(
    actor: StaffPrincipal,
    id: string,
    version: number,
    ipAddress: string,
  ): Promise<ReservationResponse> {
    let mailKey: string | null = null;
    const response = await this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const row = await this.claim(tx, id, version, false);

      if (row.status !== ReservationStatus.CONFIRMED) {
        throw new ConflictException(CANCEL_CONFIRMED_MESSAGE);
      }

      if (now >= bookingStart(row.businessDate, row.startMinutes)) {
        throw new ConflictException(CANCEL_TIME_MESSAGE);
      }

      await tx.reservation.update({
        where: { id },
        data: { status: ReservationStatus.CANCELLED, cancelledAt: now },
      });

      await this.audit.record(
        {
          actor: staffActor(actor),
          action: 'reservation.cancel',
          ref: row.number,
          before: { status: ReservationStatus.CONFIRMED },
          after: { status: ReservationStatus.CANCELLED },
          ipAddress,
        },
        tx,
      );

      mailKey = await this.mail.enqueue(tx, 'cancelled', id, {
        byStaff: true,
      });

      return readReservation(tx, id);
    });

    await this.mail.dispatch(mailKey);

    return response;
  }

  /**
   * `reservation.noshow`: a Confirmed booking whose time has passed is
   * marked No Show by staff, which frees the table. A hold never marks
   * itself (D20: no expiry job).
   */
  noShow(
    actor: StaffPrincipal,
    id: string,
    version: number,
    ipAddress: string,
  ): Promise<ReservationResponse> {
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const row = await this.claim(tx, id, version, false);

      if (row.status !== ReservationStatus.CONFIRMED) {
        throw new ConflictException(NOSHOW_CONFIRMED_MESSAGE);
      }

      if (now <= bookingStart(row.businessDate, row.startMinutes)) {
        throw new ConflictException(NOSHOW_TIME_MESSAGE);
      }

      await tx.reservation.update({
        where: { id },
        data: { status: ReservationStatus.NO_SHOW },
      });

      await this.audit.record(
        {
          actor: staffActor(actor),
          action: 'reservation.noshow',
          ref: row.number,
          before: { status: ReservationStatus.CONFIRMED },
          after: { status: ReservationStatus.NO_SHOW },
          ipAddress,
        },
        tx,
      );

      return readReservation(tx, id);
    });
  }

  /**
   * `reservation.change` (new; plan §16): Reception's "Change booking". A
   * Confirmed booking's guest, contact, note, party, table, date or time;
   * only the fields sent change. What the change touches is checked again
   * as a new booking would be: the places when the table or party
   * changes, the arrival (Reception's rules, Q30) when the date or time
   * changes, and the table's holds when the table, date or time changes
   * (a booking holds a window since #6, so a new time can meet one). Both
   * tables' locks are taken, in id order.
   */
  async change(
    actor: StaffPrincipal,
    id: string,
    request: ChangeReservationRequest,
    ipAddress: string,
  ): Promise<ReservationResponse> {
    let mailKey: string | null = null;
    let arrival: string | null = null;
    const response = await insertOrClash(
      () =>
        this.prisma.$transaction(async (tx) => {
          const now = new Date();
          const found = await tx.reservation.findUnique({
            where: { id },
            select: { tableId: true, customerId: true, email: true },
          });

          if (found === null) {
            throw new NotFoundException(RESERVATION_NOT_FOUND_MESSAGE);
          }

          await lockTables(tx, [
            found.tableId,
            request.tableId ?? found.tableId,
          ]);

          // An unlinked booking may link below (`verifiedCustomerId`), which
          // takes the email's lock. Taken here, before the claim locks the
          // booking's row, in the order every path takes them (table, email,
          // row): a first sign-in holds the email's lock and then updates
          // the unlinked bookings' rows, so taking the row first could
          // deadlock against it. A change to the booking between this read
          // and the claim moves its version, and the claim refuses.
          const linkEmail = request.email ?? found.email;

          if (found.customerId === null && linkEmail !== '') {
            await lockCustomerEmail(tx, linkEmail);
          }

          const row = await this.claim(tx, id, request.version, false);

          if (row.status !== ReservationStatus.CONFIRMED) {
            throw new ConflictException(CHANGE_CONFIRMED_MESSAGE);
          }

          const before = {
            tableId: row.tableId,
            businessDate: formatIsoDate(row.businessDate),
            startMinutes: row.startMinutes,
            party: row.party,
            name: row.name,
            phone: row.phone,
            email: row.email,
            note: row.note,
          };
          const next = {
            tableId: request.tableId ?? before.tableId,
            businessDate: request.businessDate ?? before.businessDate,
            startMinutes:
              request.time === undefined
                ? before.startMinutes
                : clockMinutes(request.time)!,
            party: request.party ?? before.party,
            name: request.name ?? before.name,
            phone:
              request.phone === undefined
                ? before.phone
                : guestPhone(request.phone),
            email: request.email ?? before.email,
            note: request.note ?? before.note,
          };
          const tableMoved = next.tableId !== before.tableId;
          const dateMoved = next.businessDate !== before.businessDate;
          const nextDate = parseIsoDate(next.businessDate)!;
          let table = await readTable(tx, next.tableId);

          if (tableMoved || next.party !== before.party) {
            table = await this.bookableTable(tx, next.tableId);

            if (next.party > table.capacity) {
              throw new BadRequestException(CAPACITY_MESSAGE);
            }
          }

          if (dateMoved || next.startMinutes !== before.startMinutes) {
            await this.assertArrival(
              tx,
              ReservationSource.RECEPTION,
              nextDate,
              next.startMinutes,
              now,
            );
          }

          if (
            tableMoved ||
            dateMoved ||
            next.startMinutes !== before.startMinutes
          ) {
            await endDueSeating(tx, this.audit, next.tableId, now);
            await this.assertTableFree(
              tx,
              next.tableId,
              nextDate,
              next.startMinutes,
              id,
              holdMessages(ReservationSource.RECEPTION),
              now,
            );
          }

          const contactChanged =
            next.email !== before.email || next.phone !== before.phone;
          const customerId =
            row.customerId === null && contactChanged
              ? await verifiedCustomerId(tx, next.email, next.phone)
              : row.customerId;

          await tx.reservation.update({
            where: { id },
            data: {
              tableId: next.tableId,
              businessDate: nextDate,
              startMinutes: next.startMinutes,
              party: next.party,
              name: next.name,
              phone: next.phone,
              email: next.email,
              note: next.note,
              customerId,
              // A new date or time gets its own reminder (Q32), unless it
              // is already under 24 hours away.
              ...(dateMoved || next.startMinutes !== before.startMinutes
                ? {
                    reminderSentAt: initialReminderStamp(
                      nextDate,
                      next.startMinutes,
                      now,
                    ),
                  }
                : {}),
            },
          });

          const previousTable = tableMoved
            ? await readTable(tx, before.tableId)
            : table;

          await this.audit.record(
            {
              actor: staffActor(actor),
              action: 'reservation.change',
              ref: row.number,
              ...changedFields(
                {
                  ...before,
                  table: previousTable!.ref,
                  time: clockText(before.startMinutes),
                },
                {
                  ...next,
                  table: table!.ref,
                  time: clockText(next.startMinutes),
                },
              ),
              ipAddress,
            },
            tx,
          );

          // The guest hears of a change to what they will find on arrival:
          // the table, the date, the time or the party (plan §9.2).
          if (
            tableMoved ||
            dateMoved ||
            next.startMinutes !== before.startMinutes ||
            next.party !== before.party
          ) {
            mailKey = await this.mail.enqueue(tx, 'changed', id, {
              byStaff: true,
            });
          }

          // Moved onto today: Reception hears of it as of a new booking.
          arrival = dateMoved
            ? await this.queueArrivalToday(tx, id, now, [actor.id])
            : null;

          return readReservation(tx, id);
        }),
      ALREADY_RESERVED_MESSAGE,
    );

    await this.mail.dispatch(mailKey, { alsoPush: [arrival] });

    return response;
  }

  /** `GET /staff/reservations`: one date's bookings (today by default), or every date's. */
  async list(query: ReservationListQuery): Promise<ReservationPageResponse> {
    const page = query.page ?? DEFAULT_PAGE;
    const pageSize = query.pageSize ?? DEFAULT_PAGE_SIZE;
    const where: Prisma.ReservationWhereInput = {};

    if (query.all !== 'true') {
      where.businessDate = parseIsoDate(query.date ?? today(new Date()))!;
    }

    const q = query.q?.trim() ?? '';

    if (q !== '') {
      // A phone is searched as stored: without spaces or dashes, and a
      // whole Nigerian number in its one form, however it was typed.
      const phone = guestPhone(q.replace(/[\s-]/g, '')) || q;

      where.OR = [
        { name: { contains: q, mode: 'insensitive' } },
        { number: { contains: q, mode: 'insensitive' } },
        { phone: { contains: phone } },
      ];
    }

    const rows = await this.prisma.reservation.findMany({
      where,
      orderBy: [
        { businessDate: 'asc' },
        { startMinutes: 'asc' },
        { createdAt: 'asc' },
        { id: 'asc' },
      ],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        ...RESERVATION_COLUMNS,
        table: {
          select: {
            code: true,
            name: true,
            venue: { select: { slug: true, staffName: true } },
          },
        },
      },
    });
    const total = await this.prisma.reservation.count({ where });

    return {
      data: rows.map(({ table, ...row }) =>
        reservationResponse(row, {
          ref: tableRef(table.venue.staffName, table.code),
          name: table.name,
          venueSlug: table.venue.slug,
          venueName: table.venue.staffName,
        }),
      ),
      page,
      pageSize,
      total,
    };
  }

  /** `GET /staff/reservations/:id`. */
  async detail(id: string): Promise<ReservationResponse> {
    const found = await this.prisma.reservation.findUnique({
      where: { id },
      select: { id: true },
    });

    if (found === null) {
      throw new NotFoundException(RESERVATION_NOT_FOUND_MESSAGE);
    }

    return readReservation(this.prisma, id);
  }

  /**
   * Claim a booking's `version` (A8), which locks it for the rest of the
   * transaction, and read it. With `lockTable`, the booking's table lock
   * is taken first (every table command takes its table's lock before any
   * row): the table is read before the claim, and a booking moved to
   * another table in between has moved its version, so the claim refuses.
   */
  async claim(tx: Tx, id: string, version: number, lockTable: boolean) {
    if (lockTable) {
      const found = await tx.reservation.findUnique({
        where: { id },
        select: { tableId: true },
      });

      if (found === null) {
        throw new NotFoundException(RESERVATION_NOT_FOUND_MESSAGE);
      }

      await lockTables(tx, [found.tableId]);
    }

    await claimVersion(tx, {
      table: 'Reservation',
      id,
      version,
      notFound: RESERVATION_NOT_FOUND_MESSAGE,
    });

    return tx.reservation.findUniqueOrThrow({
      where: { id },
      select: RESERVATION_COLUMNS,
    });
  }

  /** A table that exists and is in use, else the demo's capacity sentence (400). */
  async bookableTable(tx: Tx, id: string): Promise<TableInfo> {
    const table = await readTable(tx, id);

    if (table === null || !table.active) {
      throw new BadRequestException(CAPACITY_MESSAGE);
    }

    return table;
  }

  /** The arrival rules for the date's opening hours and the timing settings (400). */
  private async assertArrival(
    tx: Tx,
    source: ReservationSource,
    businessDate: Date,
    startMinutes: number,
    now: Date,
  ): Promise<void> {
    const problem = await this.arrivalProblemOn(
      tx,
      source,
      businessDate,
      startMinutes,
      now,
    );

    if (problem !== null) throw new BadRequestException(problem);
  }

  /**
   * `arrivalProblem` for the date's opening hours and the timing settings:
   * the sentence that refuses the arrival, or null. Public for the
   * customer's change, which answers in the account app's words.
   */
  async arrivalProblemOn(
    tx: Tx,
    source: ReservationSource,
    businessDate: Date,
    startMinutes: number,
    now: Date,
  ): Promise<string | null> {
    const hours = await tx.openingHoursDay.findUnique({
      where: { dayOfWeek: businessDate.getUTCDay() },
      select: { isClosed: true, opensAtMinutes: true, closesAtMinutes: true },
    });
    const settings = await tx.settings.findUniqueOrThrow({
      where: { singleton: true },
      select: { lastArrivalMinutes: true, slotStepMinutes: true },
    });
    return arrivalProblem({
      source,
      businessDate,
      startMinutes,
      now,
      // A day with no row has no hours: closed.
      hours: hours ?? {
        isClosed: true,
        opensAtMinutes: null,
        closesAtMinutes: null,
      },
      settings,
    });
  }

  /**
   * The demo's three holds on a table, in its order, for a booking at
   * `startMinutes` on `businessDate`:
   *
   * 1. another Confirmed or Checked In booking that holds the table at that
   *    time (`bookingHoldsAt`: from 30 minutes before its own time to 3
   *    hours after, the founder's new fixes of 2026-12-28; read from the day
   *    before to the day after, since a late hold runs past midnight). The
   *    caller has locked the table, so two bookings cannot both pass;
   * 2. a Locked seating, whatever the date;
   * 3. guests seated now (or a bill's seating, #9) taken to stay into this
   *    booking's hold (`seatedWindow`: 3 hours from when they sat down, or
   *    until now if longer). A seating that has ended by itself is not
   *    counted.
   *
   * 409 each, in `holds`' words. `except` is the booking being changed.
   */
  async assertTableFree(
    tx: Tx,
    tableId: string,
    businessDate: Date,
    startMinutes: number,
    except: string | null,
    holds: TableHoldMessages,
    now: Date,
  ): Promise<void> {
    const wanted = bookingWindow(businessDate, startMinutes);
    const nearby = await tx.reservation.findMany({
      where: {
        tableId,
        businessDate: { in: neighbourDates(businessDate) },
        status: { in: HOLDING_STATUSES },
        ...(except === null ? {} : { id: { not: except } }),
      },
      select: { businessDate: true, startMinutes: true },
    });

    if (nearby.some((row) => bookingHoldsAt(row, wanted.start))) {
      throw new ConflictException(holds.booked);
    }

    const session = await tx.tableSession.findFirst({
      where: { tableId, endedAt: null },
      select: { id: true, tableId: true, status: true, since: true },
    });

    if (session?.status === TableSessionStatus.LOCKED) {
      throw new ConflictException(holds.locked);
    }

    if (
      session?.status === TableSessionStatus.OCCUPIED &&
      !(await dueReleases(tx, [session], now)).has(session.id) &&
      windowsOverlap(seatedWindow(session.since, now), wanted)
    ) {
      throw new ConflictException(holds.seated);
    }
  }
}

/** Today in Jos, `YYYY-MM-DD`. */
function today(now: Date): string {
  return formatIsoDate(watToday(now));
}

/**
 * The sentences for the three holds on a table (409), in the words of
 * whoever is asking. Reception is told which hold it is, in the demo's
 * words. A website or app guest is told only that the place has just
 * been taken (the website's own sentence): why a table is locked, or that
 * guests are seated at it, is staff knowledge, and the floor plan the
 * guest saw showed the table free, so the answer is the same race.
 */
export interface TableHoldMessages {
  booked: string;
  locked: string;
  seated: string;
}

export function holdMessages(source: ReservationSource): TableHoldMessages {
  return source === ReservationSource.RECEPTION
    ? {
        booked: ALREADY_RESERVED_MESSAGE,
        locked: TABLE_LOCKED_MESSAGE,
        seated: GUESTS_SEATED_MESSAGE,
      }
    : {
        booked: TAKEN_ONLINE_MESSAGE,
        locked: TAKEN_ONLINE_MESSAGE,
        seated: TAKEN_ONLINE_MESSAGE,
      };
}

/**
 * The exclusion constraint that refuses two bookings of one table within 30
 * minutes of each other (#6; 3 hours until the founder's new fixes of
 * 2026-12-28). The full rule depends on which booking came first, which a
 * constraint cannot say, so `assertTableFree` decides under the table's lock
 * and this is the last line behind it.
 */
export const BOOKING_WINDOW_CONSTRAINT = 'Reservation_tableId_window_excl';

/**
 * Run a write that may meet the booking-window constraint, and answer its
 * refusal with the domain's sentence (409) rather than a 500. The
 * constraint is what decides a race between two bookings (*Data and
 * migrations*); it is recognised by its name (`isExclusionViolation`).
 * Shared with the customer's change (`CustomerReservationsService`).
 */
export async function insertOrClash<T>(
  write: () => Promise<T>,
  clash: string | (() => string),
): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (isExclusionViolation(error, BOOKING_WINDOW_CONSTRAINT)) {
      throw new ConflictException(typeof clash === 'string' ? clash : clash());
    }

    throw error;
  }
}

/**
 * The fields a change touched, as the audit row's `before` and `after`,
 * so the history reads "Party changed from 2 to 3." for each and nothing
 * for the rest. Ids and minutes are left to their readable twins (the
 * table's ref, the time).
 */
function changedFields(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): { before: Record<string, unknown>; after: Record<string, unknown> } {
  const shown = [
    'table',
    'businessDate',
    'time',
    'party',
    'name',
    'phone',
    'email',
    'note',
  ];
  const out = {
    before: {} as Record<string, unknown>,
    after: {} as Record<string, unknown>,
  };

  for (const key of shown) {
    if (before[key] !== after[key]) {
      out.before[key] = before[key];
      out.after[key] = after[key];
    }
  }

  return out;
}
