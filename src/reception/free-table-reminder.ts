/**
 * The Free Table Reminder (plan §7.5, §9.1; D37): a table where guests
 * have been seated for at least `Settings.freeTableReminderMinutes` (180
 * by default, 15 to 1440) appears on Reception's and the managers' bell,
 * asking whether they have left. For guests seated from a booking, it is
 * due when the booking's 3 hours have passed instead (the founder's
 * correction #6 of 2026-12-10: "after that, the receptionist receives a
 * reminder to release the table"). The reminder only asks; the one thing
 * that frees a table by itself is the hour after its bills are settled
 * (#9, `table-release.ts`).
 */

const MINUTE_MS = 60 * 1000;

/**
 * Whether an Occupied session seated at `since` is due a reminder at
 * `now`: at its booking's hold end when it came from a booking
 * (`bookingEnd`), else `reminderMinutes` after `since`.
 */
export function isReminderDue(
  since: Date,
  now: Date,
  reminderMinutes: number,
  bookingEnd: Date | null = null,
): boolean {
  if (bookingEnd !== null) return now.getTime() >= bookingEnd.getTime();

  return now.getTime() - since.getTime() >= reminderMinutes * MINUTE_MS;
}

/**
 * How long guests have been seated, in words (D37): minutes under an hour,
 * whole hours after. The demo said "a while" under an hour and "0 hours"
 * never, but a reminder set to 15 minutes would have read "seated a while
 * ago" for its first three quarters of an hour.
 */
export function seatedForText(since: Date, now: Date): string {
  const minutes = Math.max(
    0,
    Math.floor((now.getTime() - since.getTime()) / MINUTE_MS),
  );

  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;

  const hours = Math.floor(minutes / 60);

  return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
}

/** A staff bell item (plan §9.1): `page` is always one the recipient can open. */
export interface StaffBellItem {
  id: string;
  title: string;
  detail: string;
  page: string;
  category: string;
  /**
   * The record the page opens on, when it takes one: the New Web Docket's
   * `KOT-` ref, which Kitchen fills in (plan §9.1, C7-7).
   */
  ref?: string;
}

/**
 * The demo's Free Table Reminder item, in its words: "Booth 1 · Ada
 * seated 3 hours ago. Free it if they have left." The id names the table
 * and the seating, so a reseated table is a new item.
 */
export function freeTableReminderItem(
  session: {
    tableId: string;
    tableName: string;
    guest: string;
    since: Date;
    bookedTime?: string | null;
  },
  now: Date,
): StaffBellItem {
  const guest = session.guest || 'Guests';

  return {
    id: `free:${session.tableId}:${session.since.toISOString()}`,
    title: 'Free Table Reminder',
    detail:
      session.bookedTime === null || session.bookedTime === undefined
        ? `${session.tableName} · ${guest} seated ` +
          `${seatedForText(session.since, now)} ago. Free it if they have left.`
        : `${session.tableName} · ${guest}'s ${session.bookedTime} booking ` +
          `has had its 3 hours. Free it if they have left.`,
    page: 'reception',
    category: 'Reception',
  };
}

/**
 * The no-show reminder (the founder's correction #6 of 2026-12-10): a
 * booking neither checked in nor cancelled an hour after its time, on
 * Reception's and the managers' bell: "RSV-000012 · Ada, 19:00 at Booth
 * 1, has not checked in. Mark it as a no-show if they are not coming."
 * One item per booking; it leaves when the booking is checked in,
 * cancelled or marked.
 */
export function noShowReminderItem(booking: {
  id: string;
  number: string;
  name: string;
  time: string;
  tableName: string;
}): StaffBellItem {
  return {
    id: `noshow:${booking.id}`,
    title: 'No-Show Reminder',
    detail:
      `${booking.number} · ${booking.name}, ${booking.time} at ` +
      `${booking.tableName}, has not checked in. Mark it as a no-show if ` +
      `they are not coming.`,
    page: 'reception',
    category: 'Reception',
  };
}
