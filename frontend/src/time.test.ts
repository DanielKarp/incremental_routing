import { describe, expect, it } from 'vitest';
import {
  atLocalTime,
  clockDurationS,
  formatClock,
  formatDayAndTime,
  formatShortDate,
  formatTime,
  isPlausibleInput,
  localInputToIso,
  nowLocalInput,
} from './time';

describe('Bay Area wall time', () => {
  it('converts datetime-local values to instants in summer and winter', () => {
    expect(localInputToIso('2026-10-12T07:30')).toBe('2026-10-12T14:30:00.000Z');
    expect(localInputToIso('2026-12-01T08:00')).toBe('2026-12-01T16:00:00.000Z');
  });

  it('handles the morning clocks go back', () => {
    // 08:00 on 2026-11-01 is after the change, so PST (UTC-8).
    expect(localInputToIso('2026-11-01T08:00')).toBe('2026-11-01T16:00:00.000Z');
  });

  it('round-trips through the input format', () => {
    expect(nowLocalInput(new Date('2026-10-12T14:30:00Z'))).toBe('2026-10-12T07:30');
    // Newer ICU puts a narrow no-break space before AM.
    expect(formatTime('2026-10-12T14:30:00Z')).toMatch(/^7:30\sAM$/);
  });
});

describe('the start of a plan', () => {
  it('reads as a short day and time', () => {
    expect(formatDayAndTime('2026-10-20T16:00:00.000Z')).toMatch(/^Tue Oct 20, 9:00\sAM$/);
    // Late at night in the Bay Area is the next day in UTC.
    expect(formatDayAndTime('2026-10-21T06:30:00.000Z')).toMatch(/^Tue Oct 20, 11:30\sPM$/);
  });
});

describe('editing a time of day', () => {
  it('formats a time input value', () => {
    expect(formatClock('2026-10-12T14:30:00Z')).toBe('07:30');
  });

  it('picks the matching day nearest the old time, across midnight too', () => {
    // 07:30 local on Oct 12 -> 08:05 the same day.
    expect(atLocalTime('2026-10-12T14:30:00.000Z', '08:05')).toBe('2026-10-12T15:05:00.000Z');
    // 00:10 on Oct 13 -> 23:55 is five minutes earlier, on Oct 12.
    expect(atLocalTime('2026-10-13T07:10:00.000Z', '23:55')).toBe('2026-10-13T06:55:00.000Z');
  });
});

describe('a time still being typed', () => {
  const now = new Date('2026-10-15T18:00:00Z');

  it('takes the years typed on the way to 2026 as not typed yet', () => {
    for (const year of ['0002', '0020', '0202', '202609']) {
      expect(isPlausibleInput(`${year}-10-20T09:00`, now)).toBe(false);
    }
    expect(isPlausibleInput('2026-10-20T09:00', now)).toBe(true);
  });

  it('accepts a few years either side of this one', () => {
    expect(isPlausibleInput('2021-01-01T00:00', now)).toBe(true);
    expect(isPlausibleInput('2031-12-31T23:59', now)).toBe(true);
    expect(isPlausibleInput('2032-01-01T00:00', now)).toBe(false);
    expect(isPlausibleInput('2020-12-31T23:59', now)).toBe(false);
  });

  it('needs the whole date and time', () => {
    expect(isPlausibleInput('', now)).toBe(false);
    expect(isPlausibleInput('2026-10-20', now)).toBe(false);
  });
});

describe('a duration as the clock shows it', () => {
  it('counts the minutes between the times shown, seconds dropped as formatTime drops them', () => {
    // A wait from 7:16 to a train at 7:18:45 shows as 7:16 to 7:18: 2 min, not 2 min 45 s.
    expect(clockDurationS('2026-12-01T15:16:00.000Z', '2026-12-01T07:18:45-08:00')).toBe(120);
    expect(formatTime('2026-12-01T07:18:45-08:00')).toBe('7:18 AM');
    // The train, from 7:18:45 to 8:14: 56 min as shown (55 min 15 s exactly).
    expect(clockDurationS('2026-12-01T07:18:45-08:00', '2026-12-01T08:14:00-08:00')).toBe(56 * 60);
  });

  it('adds up, however a stretch of time is cut', () => {
    const cuts = ['07:10:00', '07:16:00', '07:18:45', '08:14:30', '08:16:59', '08:36:00'].map(
      (hms) => `2026-12-01T${hms}-08:00`,
    );
    const parts = cuts.slice(1).reduce((sum, end, i) => sum + clockDurationS(cuts[i], end), 0);
    expect(parts).toBe(clockDurationS(cuts[0], cuts.at(-1) as string));
  });
});

describe('a short date', () => {
  it('is the Bay Area date, whatever the instant says in UTC', () => {
    // 2:41 a.m. UTC on Dec 15 is still Dec 14 in the Bay Area.
    expect(formatShortDate('2026-12-15T02:41:53Z')).toBe('Dec 14, 2026');
    expect(formatShortDate('2026-11-23T10:41:53Z')).toBe('Nov 23, 2026');
  });
});
