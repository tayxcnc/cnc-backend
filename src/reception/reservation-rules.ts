import {
  ReservationSource,
  ReservationStatus,
  TableSessionStatus,
} from '../../generated/cnc-client';
import {
  NIGERIAN_PHONE,
  canonicalNigerianPhone,
} from '../common/nigerian-phone';
import { watWallClockToUtc } from '../common/wat';
import {
  ARRIVAL_SLOT_MESSAGE,
  CLOSED_DAY_MESSAGE,
  FUTURE_TIME_MESSAGE,
  OPENING_HOURS_MESSAGE,
  bigPartyMessage,
} from './reception-messages';

/**
 * The booking rules that need no database: the arrival time, the hours,
 * the grid and the large-party rule, the table's status word, and the
 * spellings Reception's records use. Pure, so the e2e suite need not wait
 * for a clock to pass a booking time.
 */

/**
 * The statuses that hold a table for the booking's window (plan §4.5), the
 * statuses of the exclusion constraint `Reservation_tableId_window_excl`.
 * One list for the booking command, the floor, the public availability and
 * account deletion, so none of them can disagree on what "booked" means.
 */
export const HOLDING_STATUSES: ReservationStatus[] = [
  ReservationStatus.CONFIRMED,
  ReservationStatus.CHECKED_IN,
];

/** `HH:mm`, zero-padded, 24-hour: the form every arrival time travels in. */
export const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** `"19:30"` → 1170, or null for anything that is not `HH:mm`. */
export function clockMinutes(text: string): number | null {
  const match = CLOCK.exec(text);

  return match === null ? null : Number(match[1]) * 60 + Number(match[2]);
}

/** 1170 → `"19:30"`. */
export function clockText(minutes: number): string {
  const hours = Math.floor(minutes / 60);

  return `${String(hours).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/**
 * A booking date as the website writes it (`lib/booking/engine.ts`
 * `dateText`): "Sat 24 Oct 2026". The date is a `@db.Date` (UTC midnight),
 * so it is formatted in UTC, never shifted a day. The booking emails and
 * the in-app list both write dates through this.
 */
export function bookingDateText(businessDate: Date): string {
  return new Intl.DateTimeFormat('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  })
    .format(businessDate)
    .replace(/,/g, '');
}

/**
 * The instant a booking starts: its date and arrival time on a wall clock
 * in Jos (A11). `businessDate` is a `@db.Date` value (UTC midnight).
 */
export function bookingStart(businessDate: Date, startMinutes: number): Date {
  return watWallClockToUtc(
    businessDate.getUTCFullYear(),
    businessDate.getUTCMonth(),
    businessDate.getUTCDate(),
    Math.floor(startMinutes / 60),
    startMinutes % 60,
  );
}

/**
 * How long a booking holds its table from its time: 3 hours (the founder's
 * correction #6 of 2026-12-10: "locked for the booked time plus 3 hours",
 * so a 7pm booking no longer blocks lunch).
 */
export const BOOKING_HOLD_MINUTES = 180;

/**
 * How long before its time a booking starts holding its table: 30 minutes
 * (the founder's new fixes of 2026-12-28). Until then another booking had to
 * be 3 hours clear on either side, so with the website's half-hour times a
 * 7pm booking took the table from 4:30pm; and a walk-in was seated up to the
 * booked minute. The exclusion constraint `Reservation_tableId_window_excl`
 * writes the same 30; a change to one is a change to both.
 */
export const BOOKING_LEAD_MINUTES = 30;

/**
 * How long after its time a booking neither checked in nor cancelled is
 * put on Reception's bell to be marked a no-show (#6): one hour.
 */
export const NO_SHOW_REMINDER_MINUTES = 60;

const MINUTE_MS = 60 * 1000;

/** A stretch of time a table is held, from `start` up to but not including `end`. */
export interface HoldWindow {
  start: Date;
  end: Date;
}

/** A booking's hold: its start and `BOOKING_HOLD_MINUTES` after. */
export function bookingWindow(
  businessDate: Date,
  startMinutes: number,
): HoldWindow {
  const start = bookingStart(businessDate, startMinutes);

  return {
    start,
    end: new Date(start.getTime() + BOOKING_HOLD_MINUTES * MINUTE_MS),
  };
}

/**
 * The hold guests seated at `since` are taken to have, as a booking at
 * that time would: `BOOKING_HOLD_MINUTES`, or until `now` when they have
 * stayed longer. A booking is checked against the guests seated now by it.
 */
export function seatedWindow(since: Date, now: Date): HoldWindow {
  return {
    start: since,
    end: new Date(
      Math.max(
        now.getTime(),
        since.getTime() + BOOKING_HOLD_MINUTES * MINUTE_MS,
      ),
    ),
  };
}

/**
 * Whether a booking keeps its table from anyone arriving at `arrival`: from
 * `BOOKING_LEAD_MINUTES` before its time to `BOOKING_HOLD_MINUTES` after it.
 *
 * The one test for a walk-in now, today's floor, the website's plan and
 * another booking's time, so none of them can disagree. It asks only when
 * the new guests arrive, not how long they stay: a table booked for 19:00
 * can still be booked for 18:00, and Reception sees the 19:00 beside it (the
 * founder's new fixes of 2026-12-28).
 */
export function bookingHoldsAt(
  booking: { businessDate: Date; startMinutes: number },
  arrival: Date,
): boolean {
  const { start, end } = bookingWindow(
    booking.businessDate,
    booking.startMinutes,
  );

  return (
    arrival.getTime() >= start.getTime() - BOOKING_LEAD_MINUTES * MINUTE_MS &&
    arrival.getTime() < end.getTime()
  );
}

/** Whether two holds share any instant (touching ends do not). */
export function windowsOverlap(a: HoldWindow, b: HoldWindow): boolean {
  return (
    a.start.getTime() < b.end.getTime() && b.start.getTime() < a.end.getTime()
  );
}

/**
 * Whether a Confirmed booking is due Reception's no-show reminder at
 * `now`: `NO_SHOW_REMINDER_MINUTES` after its time.
 */
export function noShowReminderDue(
  businessDate: Date,
  startMinutes: number,
  now: Date,
): boolean {
  return (
    now.getTime() >=
    bookingStart(businessDate, startMinutes).getTime() +
      NO_SHOW_REMINDER_MINUTES * MINUTE_MS
  );
}

/** The dates whose bookings can reach into `date`'s: the day before, it, and the day after. */
export function neighbourDates(date: Date): Date[] {
  const day = 24 * 60 * MINUTE_MS;

  return [new Date(date.getTime() - day), date, new Date(date.getTime() + day)];
}

/**
 * How long before a booking starts a customer may still change or cancel
 * it online (Q6: "until 24 hours before the booking (≥ 24 h)"). After that,
 * they call CNC; staff can still change or cancel it.
 */
export const CHANGE_WINDOW_MS = 24 * 60 * 60 * 1000;

/** The last instant a customer may change or cancel the booking online. */
export function changeableUntil(
  businessDate: Date,
  startMinutes: number,
): Date {
  return new Date(
    bookingStart(businessDate, startMinutes).getTime() - CHANGE_WINDOW_MS,
  );
}

/**
 * Whether the booking is less than 24 hours away at `now` (Q6), so the
 * customer's change or cancel is refused. Exactly 24 hours ahead is still
 * allowed ("≥ 24 h"); a booking whose time has passed is inside too.
 */
export function insideChangeWindow(
  businessDate: Date,
  startMinutes: number,
  now: Date,
): boolean {
  return now.getTime() > changeableUntil(businessDate, startMinutes).getTime();
}

/**
 * How long before a booking its reminder goes (Q32's default: "24 hours
 * before"). Its own constant, not `CHANGE_WINDOW_MS`: the two answers
 * (Q6, Q32) are the founder's separately and may part.
 */
export const REMINDER_LEAD_MS = 24 * 60 * 60 * 1000;

/** The instant a booking's reminder is due: `REMINDER_LEAD_MS` before it starts. */
export function reminderDueAt(businessDate: Date, startMinutes: number): Date {
  return new Date(
    bookingStart(businessDate, startMinutes).getTime() - REMINDER_LEAD_MS,
  );
}

/**
 * What a booking's `reminderSentAt` starts as when it is made, or when its
 * date or time is changed, at `now`: `now` when it is already less than
 * `REMINDER_LEAD_MS` away, so the reminders sweep passes it by (Q32: "none
 * for bookings made less than 24 hours ahead"; a guest who has just
 * chosen the time needs no reminder of it), else null, so the sweep sends
 * one when it falls due. Exactly 24 hours ahead still gets one, as Q6
 * still allows a change then.
 */
export function initialReminderStamp(
  businessDate: Date,
  startMinutes: number,
  now: Date,
): Date | null {
  return now.getTime() > reminderDueAt(businessDate, startMinutes).getTime()
    ? now
    : null;
}

/**
 * Whether the reminders sweep sends a booking's reminder at `now`: it is
 * due, and the booking has not started. A sweep that did not run for a
 * day sends nothing for a booking already begun.
 */
export function reminderDue(
  businessDate: Date,
  startMinutes: number,
  now: Date,
): boolean {
  return (
    now.getTime() >= reminderDueAt(businessDate, startMinutes).getTime() &&
    now.getTime() < bookingStart(businessDate, startMinutes).getTime()
  );
}

/** One day's opening hours (`OpeningHoursDay`). */
export interface DayHours {
  isClosed: boolean;
  opensAtMinutes: number | null;
  closesAtMinutes: number | null;
}

/** The two timing settings the website's arrival list is built from. */
export interface ArrivalSettings {
  lastArrivalMinutes: number;
  slotStepMinutes: number;
}

/** The website and the app: the channels the arrival grid binds (Q30). */
function isOnline(source: ReservationSource): boolean {
  return source !== ReservationSource.RECEPTION;
}

/**
 * Whether a booking's arrival is one the channel may book, or the sentence
 * that refuses it (400), in this order:
 *
 * 1. In the future: Reception's demo rule is "not before now"
 *    (`>=`); the website lists only times after the current minute, so an
 *    online booking must be later than now.
 * 2. On a day the opening hours do not mark closed.
 * 3. Within the day's hours, from opening to before closing (Q30's
 *    default: Reception is limited to the opening hours, 08:00 to 23:59).
 * 4. Online only (Q30: "the 30-minute grid and 23:00 last arrival apply to
 *    web and app only"): on the grid from opening, every
 *    `slotStepMinutes`, and no later than `lastArrivalMinutes`.
 */
export function arrivalProblem(input: {
  source: ReservationSource;
  businessDate: Date;
  startMinutes: number;
  now: Date;
  hours: DayHours;
  settings: ArrivalSettings;
}): string | null {
  const { source, businessDate, startMinutes, now, hours, settings } = input;
  const start = bookingStart(businessDate, startMinutes).getTime();
  const future = isOnline(source)
    ? start > now.getTime()
    : start >= now.getTime();

  if (!future) return FUTURE_TIME_MESSAGE;

  if (
    hours.isClosed ||
    hours.opensAtMinutes === null ||
    hours.closesAtMinutes === null
  ) {
    return CLOSED_DAY_MESSAGE;
  }

  if (
    startMinutes < hours.opensAtMinutes ||
    startMinutes >= hours.closesAtMinutes
  ) {
    return OPENING_HOURS_MESSAGE;
  }

  if (
    isOnline(source) &&
    (startMinutes > settings.lastArrivalMinutes ||
      (startMinutes - hours.opensAtMinutes) % settings.slotStepMinutes !== 0)
  ) {
    return ARRIVAL_SLOT_MESSAGE;
  }

  return null;
}

/**
 * The arrival times a website or app guest is offered on `businessDate`,
 * as `HH:mm`, earliest first (`GET /venues/:venue/availability`): every
 * minute from the day's opening to its closing that `arrivalProblem`
 * accepts for an online booking, on the grid. Built from that one rule, so
 * a time offered is a time the booking command takes. Today's passed
 * times are dropped, as the website's `arrivalSlots` drops them.
 */
export function arrivalTimes(input: {
  businessDate: Date;
  now: Date;
  hours: DayHours;
  settings: ArrivalSettings;
}): string[] {
  const { hours } = input;

  if (
    hours.isClosed ||
    hours.opensAtMinutes === null ||
    hours.closesAtMinutes === null
  ) {
    return [];
  }

  const times: string[] = [];

  for (
    let minutes = hours.opensAtMinutes;
    minutes < hours.closesAtMinutes;
    minutes += input.settings.slotStepMinutes
  ) {
    const problem = arrivalProblem({
      ...input,
      source: ReservationSource.WEB,
      startMinutes: minutes,
    });

    if (problem === null) times.push(clockText(minutes));
  }

  return times;
}

/** What the website shows a table as (plan §5.1, §7.5). */
export const PUBLIC_TABLE_STATUSES = [
  'AVAILABLE',
  'RESERVED',
  'OCCUPIED',
  'BLOCKED',
] as const;

export type PublicTableStatus = (typeof PUBLIC_TABLE_STATUSES)[number];

/**
 * A floor status as the website names it: a Locked table is "blocked"
 * (plan §7.5; the website shows it as Unavailable), and nothing of why it
 * is locked leaves the staff app.
 */
export function publicTableStatus(status: FloorStatus): PublicTableStatus {
  return status === 'LOCKED' ? 'BLOCKED' : status;
}

/**
 * The large-party rule: a website or app booking for `bigParty` guests or
 * more goes to the team instead (plan Q7: 4+ Dining, 5+ Lounge), refused
 * with the website's own note. Reception is the team, so it is never
 * refused for size here; the table's places still bind it.
 */
export function bigPartyProblem(
  source: ReservationSource,
  party: number,
  bigParty: number,
): string | null {
  return isOnline(source) && party >= bigParty
    ? bigPartyMessage(bigParty)
    : null;
}

/**
 * How a guest's phone is kept: a Nigerian mobile number, typed with or
 * without spaces or dashes, in the one form CNC stores (`0` plus 10 digits,
 * `canonicalNigerianPhone`), so the Q35 link and a search find it however
 * it was typed; anything else (a visitor's foreign number) as typed. The
 * demo required only that a phone was given.
 */
export function guestPhone(text: string): string {
  const compact = text.replace(/[\s-]/g, '');

  return NIGERIAN_PHONE.test(compact)
    ? canonicalNigerianPhone(compact)
    : text.trim();
}

/**
 * A table's reference in the history and the staff app: the room's
 * initial and the table's code, `D-B1`, `L-TS1` (the demo's own table
 * ids). Codes repeat across rooms (TS1 to TS3), so the code alone is not
 * one table.
 */
export function tableRef(venueStaffName: string, code: string): string {
  return `${venueStaffName.charAt(0).toUpperCase()}-${code}`;
}

/** What Reception's floor shows a table as (plan §7.5). */
export const FLOOR_STATUSES = [
  'AVAILABLE',
  'OCCUPIED',
  'RESERVED',
  'LOCKED',
] as const;

export type FloorStatus = (typeof FLOOR_STATUSES)[number];

/**
 * A table's status on a date (plan §7.5, the demo's `tableStatus`):
 * Locked whenever a Locked session holds it; Occupied when guests are
 * seated, or a bill is open on it (the founder's correction #9), and the
 * date is today (a session is now, so it does not occupy a future
 * evening); Reserved when a Confirmed or Checked In booking holds it
 * (`booked`: for today, a booking whose hold meets a walk-in's from now,
 * the same test `table.allocate` refuses on; for another date, any
 * booking that date); otherwise Available.
 */
export function floorStatus(input: {
  session: TableSessionStatus | null;
  isToday: boolean;
  booked: boolean;
  billOpen?: boolean;
}): FloorStatus {
  if (input.session === TableSessionStatus.LOCKED) return 'LOCKED';
  if (
    (input.session === TableSessionStatus.OCCUPIED || input.billOpen) &&
    input.isToday
  ) {
    return 'OCCUPIED';
  }

  return input.booked ? 'RESERVED' : 'AVAILABLE';
}
