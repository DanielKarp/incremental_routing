import type { FeedInfo } from './api';

interface Dated {
  start_date: string | null;
  end_date: string | null;
}

const outside = (r: Dated, day: string) =>
  Boolean((r.end_date && r.end_date < day) || (r.start_date && r.start_date > day));

/**
 * When the timetable's data was last loaded from the feeds (each build loads them afresh): the
 * latest of their loaded_at, or null with no feeds, as before the timetable has come.
 */
export function lastUpdated(feeds: FeedInfo[]): string | null {
  const times = feeds.map((f) => f.loaded_at).filter((t) => !Number.isNaN(Date.parse(t)));
  if (!times.length) return null;
  return times.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));
}

/**
 * Who has no schedule on `day` (YYYY-MM-DD): each agency whose dates don't include it, or the
 * whole feed when the timetable doesn't list agencies.
 */
export function uncoveredOn(feeds: FeedInfo[], day: string): string[] {
  return feeds.flatMap((f) => {
    if (!f.agencies?.length) return outside(f, day) ? [f.feed_id] : [];
    return f.agencies.filter((a) => outside(a, day)).map((a) => a.name ?? f.feed_id);
  });
}
