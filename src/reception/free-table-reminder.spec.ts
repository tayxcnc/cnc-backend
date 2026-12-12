import {
  freeTableReminderItem,
  isReminderDue,
  noShowReminderItem,
  seatedForText,
} from './free-table-reminder';

const SINCE = new Date('2026-10-21T15:00:00.000Z');
const after = (minutes: number) => new Date(SINCE.getTime() + minutes * 60_000);

describe('isReminderDue', () => {
  it('is due from the reminder time on, not a minute before', () => {
    expect(isReminderDue(SINCE, after(179), 180)).toBe(false);
    expect(isReminderDue(SINCE, after(180), 180)).toBe(true);
    expect(isReminderDue(SINCE, after(15), 15)).toBe(true);
  });
});

describe('seatedForText', () => {
  it('words under an hour in minutes (D37), never "0 hours"', () => {
    expect(seatedForText(SINCE, after(15))).toBe('15 minutes');
    expect(seatedForText(SINCE, after(1))).toBe('1 minute');
    expect(seatedForText(SINCE, after(59))).toBe('59 minutes');
  });

  it('words an hour or more in whole hours, as the demo does', () => {
    expect(seatedForText(SINCE, after(60))).toBe('1 hour');
    expect(seatedForText(SINCE, after(185))).toBe('3 hours');
  });
});

describe('freeTableReminderItem', () => {
  it('is the demo’s bell item, opening Reception', () => {
    expect(
      freeTableReminderItem(
        { tableId: 't1', tableName: 'Booth 1', guest: 'Ada', since: SINCE },
        after(185),
      ),
    ).toEqual({
      id: 'free:t1:2026-10-21T15:00:00.000Z',
      title: 'Free Table Reminder',
      detail: 'Booth 1 · Ada seated 3 hours ago. Free it if they have left.',
      page: 'reception',
      category: 'Reception',
    });
  });

  it('says "Guests" when no name was given', () => {
    expect(
      freeTableReminderItem(
        { tableId: 't1', tableName: 'Booth 1', guest: '', since: SINCE },
        after(30),
      ).detail,
    ).toBe(
      'Booth 1 · Guests seated 30 minutes ago. Free it if they have left.',
    );
  });
});

describe('the founder’s correction #6 (2026-12-10)', () => {
  it('guests seated from a booking are reminded when its 3 hours are up, whenever they sat down', () => {
    const bookingEnd = after(120);

    expect(isReminderDue(SINCE, after(119), 180, bookingEnd)).toBe(false);
    expect(isReminderDue(SINCE, after(120), 180, bookingEnd)).toBe(true);
  });

  it('words the booked reminder by the booking’s time', () => {
    expect(
      freeTableReminderItem(
        {
          tableId: 't1',
          tableName: 'Booth 1',
          guest: 'Ada',
          since: SINCE,
          bookedTime: '19:00',
        },
        after(200),
      ).detail,
    ).toBe(
      "Booth 1 · Ada's 19:00 booking has had its 3 hours. Free it if they have left.",
    );
  });

  it('asks Reception to mark a booking a no-show, one item per booking', () => {
    expect(
      noShowReminderItem({
        id: 'r1',
        number: 'RSV-000012',
        name: 'Ada',
        time: '19:00',
        tableName: 'Booth 1',
      }),
    ).toEqual({
      id: 'noshow:r1',
      title: 'No-Show Reminder',
      detail:
        'RSV-000012 · Ada, 19:00 at Booth 1, has not checked in. Mark it as a no-show if they are not coming.',
      page: 'reception',
      category: 'Reception',
    });
  });
});
