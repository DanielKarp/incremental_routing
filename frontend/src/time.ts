// All times are shown in the planning region's zone, whatever the browser's own zone is.
export const PLAN_TZ = 'America/Los_Angeles';

const timeFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: PLAN_TZ,
  hour: 'numeric',
  minute: '2-digit',
});

const partsFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: PLAN_TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

const dateFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: PLAN_TZ,
  weekday: 'long',
  year: 'numeric',
  month: 'long',
  day: 'numeric',
});

const weekdayFormat = new Intl.DateTimeFormat('en-US', { timeZone: PLAN_TZ, weekday: 'short' });

const monthDayYearFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: PLAN_TZ,
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

const shortDateFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: PLAN_TZ,
  weekday: 'short',
  month: 'short',
  day: 'numeric',
});

export function formatTime(iso: string): string {
  return timeFormat.format(new Date(iso));
}

/**
 * The time from one instant to another as their clock times show it: to the minute, with the
 * seconds dropped as formatTime drops them. A wait from 7:16:00 to a train at 7:18:45 shows as
 * 7:16 to 7:18, so it's 2 min, not the 2 min 45 s that rounds to 3. However the legs of a trip
 * are cut, these add up to the trip's own, as shown.
 */
export function clockDurationS(startIso: string, endIso: string): number {
  const minute = (iso: string) => Math.floor(Date.parse(iso) / 60_000);
  return (minute(endIso) - minute(startIso)) * 60;
}

/** "Monday, October 12, 2026". */
export function formatDate(iso: string): string {
  return dateFormat.format(new Date(iso));
}

/** "Oct 12, 2026". */
export function formatShortDate(iso: string): string {
  return monthDayYearFormat.format(new Date(iso));
}

/** "Tue Oct 20, 9:00 AM". */
export function formatDayAndTime(iso: string): string {
  const parts = shortDateFormat.formatToParts(new Date(iso));
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('weekday')} ${part('month')} ${part('day')}, ${formatTime(iso)}`;
}

/** Time of day, with the weekday added when it falls on a different local day from `reference`. */
export function formatTimeOnDay(iso: string, reference: string): string {
  const sameDay = formatLocalDateTime(iso).slice(0, 10) === formatLocalDateTime(reference).slice(0, 10);
  return sameDay ? formatTime(iso) : `${weekdayFormat.format(new Date(iso))} ${formatTime(iso)}`;
}

export function formatDuration(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** Wall-clock fields of an instant in PLAN_TZ. */
function zonedParts(date: Date): Record<string, number> {
  return Object.fromEntries(
    partsFormat
      .formatToParts(date)
      .filter((p) => p.type !== 'literal')
      .map((p) => [p.type, Number(p.value)]),
  );
}

const pad = (n: number) => String(n).padStart(2, '0');

/** The current time in PLAN_TZ as a datetime-local input value ("2026-10-12T07:50"). */
export function nowLocalInput(now: Date = new Date()): string {
  return formatLocalDateTime(now.toISOString()).replace(' ', 'T');
}

/** An instant as a datetime-local input value in PLAN_TZ. */
export function toLocalInput(iso: string): string {
  return nowLocalInput(new Date(iso));
}

/** "2026-10-12 07:30" in PLAN_TZ: unambiguous for files and spreadsheets. */
export function formatLocalDateTime(iso: string): string {
  const p = zonedParts(new Date(iso));
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}`;
}

/** "08:30": an instant's PLAN_TZ wall-clock time as a time input value. */
export function formatClock(iso: string): string {
  const p = zonedParts(new Date(iso));
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

/**
 * The instant at wall-clock time `hhmm` ("08:35") in PLAN_TZ closest to `reference`, so an
 * edited time stays on the right day even when a trip crosses midnight.
 */
export function atLocalTime(reference: string, hhmm: string): string {
  const day = zonedParts(new Date(reference));
  const ref = Date.parse(reference);
  let best: string | null = null;
  for (const offset of [-1, 0, 1]) {
    const d = new Date(Date.UTC(day.year, day.month - 1, day.day + offset));
    const date = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
    const candidate = localInputToIso(`${date}T${hhmm}`);
    if (best === null || Math.abs(Date.parse(candidate) - ref) < Math.abs(Date.parse(best) - ref)) {
      best = candidate;
    }
  }
  return best!;
}

// While you type a year, the time field reads 0002, 0020, 0202 and so on, or 202609 if you
// type on. A date more than this many years from today is taken as one still being typed.
export const PLAUSIBLE_YEARS = 5;

/**
 * Whether a datetime-local value is a whole date and time, in a year within PLAUSIBLE_YEARS
 * of this one (in PLAN_TZ). Anything else counts as not typed yet.
 */
export function isPlausibleInput(value: string, now: Date = new Date()): boolean {
  const match = /^(\d{4})-\d{2}-\d{2}T\d{2}:\d{2}$/.exec(value);
  return !!match && Math.abs(Number(match[1]) - zonedParts(now).year) <= PLAUSIBLE_YEARS;
}

/** A datetime-local value read as PLAN_TZ wall time, as an ISO instant. */
export function localInputToIso(value: string): string {
  const [y, mo, d, h, mi] = value.split(/[-T:]/).map(Number);
  const wallAsUtc = Date.UTC(y, mo - 1, d, h, mi);
  const offsetAt = (utcMs: number) => {
    const p = zonedParts(new Date(utcMs));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - utcMs;
  };
  // Guess with the offset at the wall time, then correct once in case DST changed in between.
  let utcMs = wallAsUtc - offsetAt(wallAsUtc);
  utcMs = wallAsUtc - offsetAt(utcMs);
  return new Date(utcMs).toISOString();
}
