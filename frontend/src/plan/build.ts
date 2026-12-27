// Turn API results into plan legs. Pure functions; the UI does the fetching.

import type {
  NearbyStop,
  PathMode,
  RouteInfo,
  RouteResult,
  Station,
  Stop,
  TransitCall,
  TripDetail,
  TripStop,
} from '../api';
import { formatDuration, formatTime } from '../time';
import {
  SAME_PLACE_M,
  addSeconds,
  distanceM,
  newLegId,
  planEnd,
  planPlaces,
  planStart,
  samePlace,
  tidyName,
  toMs,
} from './plan';
import type { Direction, Leg, PathInfo, Place, Plan, Waypoint } from './types';

const ACCESS_WORDS: Record<PathMode, string> = { walk: 'walk', bike: 'bike ride' };

// As timetable/geo.ts estimates access times, for when the router is unavailable.
const DETOUR_FACTOR = 1.3;
const SPEEDS_MPS: Record<PathMode, number> = { walk: 1.3, bike: 4.5 };

/** A picked point this close to a stop is labelled after it. */
export const NEAR_STOP_M = 150;

export function routeLabel(route: RouteInfo): string {
  return route.short_name || route.long_name || route.route_id;
}

export function stopPlace(stop: Stop): Place {
  return { lat: stop.lat, lon: stop.lon, name: stop.name, stopId: stop.stop_id };
}

/** A station picked on the map, as the place to start from: there, and at all its stops. */
export function stationPlace(station: Station): Place {
  return {
    lat: station.lat,
    lon: station.lon,
    name: station.name,
    stationStops: [...station.stops],
  };
}

/**
 * The station you're at, for starting from your location: the nearest rail, ferry or light
 * rail station within SAME_PLACE_M of you, as a station's stops are all within that of its
 * point. Not bus stops: in a city there's one that near almost anywhere. Null if none is.
 */
export function stationAt(stations: Station[], point: { lat: number; lon: number }) {
  let nearest: Station | null = null;
  let nearestM = SAME_PLACE_M;
  for (const station of stations) {
    if (station.tier === 'bus') continue;
    const m = distanceM(station, point);
    if (m <= nearestM) [nearest, nearestM] = [station, m];
  }
  return nearest;
}

/** Default label for a point picked on the map: the nearest stop if close, else coordinates. */
export function pinName(point: { lat: number; lon: number }, nearest?: NearbyStop | null): string {
  if (nearest && nearest.distance_m <= NEAR_STOP_M) return `Near ${nearest.name}`;
  return `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}`;
}

/**
 * A new walk or bike end point near a place you named in the plan takes its name: going back
 * home is "Home" again. The nearest such place within SAME_PLACE_M counts, except stops, places
 * still named after a stop or by their coordinates, and the end of the plan you're extending
 * from. The point stays where you picked it, unless that place is the other end of the plan:
 * then it's that place, so a round trip ends exactly where it began. Null when no place you
 * named is that near, and the point is named after a stop as before (pinName).
 */
export function namedPlaceNear(
  plan: Plan,
  point: { lat: number; lon: number },
  direction: Direction,
): Place | null {
  const forward = direction === 'forward';
  const frontier = (forward ? planEnd(plan) : planStart(plan)).place;
  const otherEnd = (forward ? planStart(plan) : planEnd(plan)).place;
  let nearest: Place | null = null;
  let nearestM = SAME_PLACE_M;
  for (const place of planPlaces(plan)) {
    if (!place.named || !place.name || place.stopId || samePlace(place, frontier)) continue;
    const m = distanceM(place, point);
    if (m <= nearestM) [nearest, nearestM] = [place, m];
  }
  if (!nearest?.name) return null;
  const at = samePlace(nearest, otherEnd) ? nearest : point;
  return { lat: at.lat, lon: at.lon, name: nearest.name, named: true };
}

/**
 * Where a walk or bike leg to a point you clicked goes, once you've named it in the card. That's
 * the place namedPlaceNear gave it, unless that put it on the other end of the plan and you've
 * given it a name of its own: then it's somewhere else, so it goes back where you clicked. Places
 * at the same spot are one place, with one name.
 */
export function placeAsNamed(plan: Plan, place: Place, point: { lat: number; lon: number }): Place {
  const there = planPlaces(plan).find((p) => samePlace(p, place));
  if (!there || tidyName(there.name ?? '') === tidyName(place.name ?? '')) return place;
  return { ...place, lat: point.lat, lon: point.lon };
}

/**
 * The start moved to `point`, still with a name you gave it: a nudge of its pin, say, no further
 * than SAME_PLACE_M. Null for a longer move, or a place named after a stop or by its coordinates,
 * which is then named again (see pinName).
 */
export function nudgedPlace(from: Place | null, point: { lat: number; lon: number }): Place | null {
  if (!from?.named || !from.name || distanceM(from, point) > SAME_PLACE_M) return null;
  return { lat: point.lat, lon: point.lon, name: from.name, named: true };
}

/**
 * Whether getting between a place and a stop needs a walk leg of its own: not when the stop is
 * there, or is one of the station's that the place is.
 */
export function needsConnector(from: Place, stop: Place): boolean {
  if (stop.stopId && from.stationStops?.includes(stop.stopId)) return false;
  return distanceM(from, stop) > SAME_PLACE_M;
}

/**
 * Where the walk or bike ride between the frontier and a stop goes: from the frontier to the
 * stop forwards, from the stop to the frontier backwards. Null when the stop is at the frontier.
 */
export function connectorEnds(
  frontier: Place,
  stop: Place,
  direction: Direction,
): { from: Place; to: Place } | null {
  if (!needsConnector(frontier, stop)) return null;
  return direction === 'forward' ? { from: frontier, to: stop } : { from: stop, to: frontier };
}

/** Stand-in for a router result: straight-line distance with a detour factor. */
export function estimatedRoute(mode: PathMode, from: Place, to: Place): RouteResult {
  const distance = distanceM(from, to) * DETOUR_FACTOR;
  return {
    mode,
    provider: 'estimate',
    distance_m: distance,
    duration_s: distance / SPEEDS_MPS[mode],
    geometry: [
      [from.lon, from.lat],
      [to.lon, to.lat],
    ],
  };
}

/**
 * A route's duration rounded up to whole minutes. Timetables are in minutes too, so every time
 * in a plan stays on the minute and rounding up keeps connections on the safe side.
 */
export function pathDurationS(route: RouteResult): number {
  return Math.ceil(route.duration_s / 60) * 60;
}

/** Path info for a leg; also used when swapping a leg between walking and cycling. */
export function pathInfo(route: RouteResult, durationS: number = pathDurationS(route)): PathInfo {
  return {
    provider: route.provider,
    distanceM: route.distance_m,
    routedDurationS: durationS,
    geometry: route.geometry,
    // A profile needs two heights or more; saved plans are checked for the same.
    ...(route.elevation_m && route.elevation_m.length > 1 && route.elevation_interval_m
      ? { elevation: { intervalM: route.elevation_interval_m, heightsM: route.elevation_m } }
      : {}),
  };
}

/**
 * A walk or bike leg that leaves `from` at its time: planned forwards, or a walk to or from a
 * stop, which always leaves immediately (PLAN.md §9, decision 1).
 */
export function pathLeg(from: Waypoint, to: Place, route: RouteResult): Leg {
  const durationS = pathDurationS(route);
  return {
    id: newLegId(),
    mode: route.mode,
    fixed: 'start',
    start: from,
    end: { place: to, time: addSeconds(from.time, durationS) },
    path: pathInfo(route, durationS),
  };
}

/** A walk or bike leg planned backwards: it arrives at `to` exactly at its time. */
export function pathLegArriving(from: Place, to: Waypoint, route: RouteResult): Leg {
  const durationS = pathDurationS(route);
  return {
    id: newLegId(),
    mode: route.mode,
    fixed: 'end',
    start: { place: from, time: addSeconds(to.time, -durationS) },
    end: to,
    path: pathInfo(route, durationS),
  };
}

/** A wait you add yourself: after the end of the plan, or before its start. */
export function waitLeg(at: Waypoint, durationS: number, direction: Direction): Leg {
  if (direction === 'forward') {
    return {
      id: newLegId(),
      mode: 'wait',
      fixed: 'start',
      start: at,
      end: { place: at.place, time: addSeconds(at.time, durationS) },
    };
  }
  return {
    id: newLegId(),
    mode: 'wait',
    fixed: 'end',
    start: { place: at.place, time: addSeconds(at.time, -durationS) },
    end: at,
  };
}

/** Ride `trip` from the stop at boardSeq to the stop at alightSeq. */
export function transitLeg(trip: TripDetail, boardSeq: number, alightSeq: number): Leg {
  const board = trip.stops.find((s) => s.stop_sequence === boardSeq);
  const alight = trip.stops.find((s) => s.stop_sequence === alightSeq);
  if (!board || !alight || alightSeq <= boardSeq) {
    throw new Error(`Can't ride ${trip.trip_id} from stop #${boardSeq} to #${alightSeq}`);
  }
  const ridden = trip.stops.filter(
    (s) => s.stop_sequence >= boardSeq && s.stop_sequence <= alightSeq,
  );
  const geometry = shapeBetween(trip, board, alight);
  return {
    id: newLegId(),
    mode: 'transit',
    start: { place: stopPlace(board.stop), time: board.departure },
    end: { place: stopPlace(alight.stop), time: alight.arrival },
    transit: {
      tripId: trip.trip_id,
      serviceDate: trip.service_date,
      routeName: routeLabel(trip.route),
      headsign: trip.headsign,
      ...(trip.train_number && { trainNumber: trip.train_number }),
      color: trip.route.color,
      textColor: trip.route.text_color,
      bikesAllowed: trip.bikes_allowed === 1 ? true : trip.bikes_allowed === 2 ? false : null,
      agency: trip.route.agency ?? null,
      ...(geometry && { geometry }),
      stops: ridden.map((s) => ({
        stopId: s.stop.stop_id,
        name: s.stop.name,
        lat: s.stop.lat,
        lon: s.stop.lon,
        time: s.departure,
      })),
    },
  };
}

/**
 * The trip's shape from one stop to another, starting and ending exactly at the stops. Null
 * when the feed has no shape for the trip.
 */
export function shapeBetween(
  trip: TripDetail,
  from: TripStop,
  to: TripStop,
): [number, number][] | null {
  if (!trip.shape || from.shape_index == null || to.shape_index == null) return null;
  return [
    [from.stop.lon, from.stop.lat],
    ...trip.shape.slice(from.shape_index, to.shape_index + 1),
    [to.stop.lon, to.stop.lat],
  ];
}

/** The stops you could choose: where to get off after `stopSequence` (forwards), or where to
 * get on before it (backwards). */
export function stopChoices(trip: TripDetail, stopSequence: number, direction: Direction) {
  return trip.stops.filter((s) =>
    direction === 'forward'
      ? s.stop_sequence > stopSequence && s.can_alight
      : s.stop_sequence < stopSequence && s.can_board,
  );
}

/** The line to preview while choosing where to get off (forwards) or on (backwards). */
export function previewLine(trip: TripDetail, stopSequence: number, direction: Direction) {
  const at = trip.stops.find((s) => s.stop_sequence === stopSequence);
  const first = trip.stops[0];
  const last = trip.stops[trip.stops.length - 1];
  const shaped = at && (direction === 'forward' ? shapeBetween(trip, at, last) : shapeBetween(trip, first, at));
  if (shaped) return shaped;
  return trip.stops
    .filter((s) => (direction === 'forward' ? s.stop_sequence >= stopSequence : s.stop_sequence <= stopSequence))
    .map((s): [number, number] => [s.stop.lon, s.stop.lat]);
}

/** A trip picked from the list that the routed walk or bike ride to (or from) its stop misses. */
export interface MissedTrip {
  /** "The walk to Millbrae takes 14 min, so you'd miss the 10:27 AM." */
  reason: string;
  /**
   * The line's listed trip the route does make: its next one forwards, its latest one
   * backwards. Null when none of them makes it, which the reason then says.
   */
  instead: TransitCall | null;
}

/**
 * Whether the routed walk or bike ride between the frontier and a picked trip's stop makes the
 * trip. Forwards it leaves the plan's end at once and must reach the stop by the departure;
 * backwards it leaves the stop on arrival and must reach the plan's start by its time. The list
 * only estimates that, so a listed trip can turn out to be missed. `line` holds the trips listed
 * for the picked one's line (see groupCalls). Null when the trip is made.
 */
export function missedTrip(
  frontier: Waypoint,
  call: TransitCall,
  line: TransitCall[],
  route: RouteResult,
  direction: Direction,
): MissedTrip | null {
  const forward = direction === 'forward';
  const durationS = pathDurationS(route);
  const makes = (c: TransitCall) =>
    forward
      ? toMs(frontier.time) + durationS * 1000 <= toMs(c.departure)
      : toMs(c.arrival) + durationS * 1000 <= toMs(frontier.time);
  if (makes(call)) return null;
  // The route only fits trips from the same stop.
  const made = line
    .filter((c) => c.stop.stop_id === call.stop.stop_id && makes(c))
    .sort((a, b) =>
      forward ? toMs(a.departure) - toMs(b.departure) : toMs(b.arrival) - toMs(a.arrival),
    );
  const way = `${ACCESS_WORDS[route.mode]} ${forward ? 'to' : 'from'} ${call.stop.name}`;
  const takes = `The ${way} takes ${formatDuration(durationS)}`;
  const reason = forward
    ? `${takes}, so you'd miss the ${formatTime(call.departure)}.`
    : `${takes}, so the ${formatTime(call.arrival)} gets you there too late.`;
  if (made.length) return { reason, instead: made[0] };
  const none = forward
    ? "None of this line's listed departures leaves late enough."
    : "None of this line's listed arrivals is early enough.";
  return { reason: `${reason} ${none}`, instead: null };
}

export type LegsResult = { ok: true; legs: Leg[] } | { ok: false; reason: string };

/**
 * Planning forwards: the legs that take you from the frontier (the plan's end) onto `trip` and
 * off at alightSeq. A walk or bike ride to the boarding stop comes first when it isn't at the
 * frontier. Waits are added by withWaits. Pass that route whenever needsConnector says so.
 */
export function boardingLegs(
  frontier: Waypoint,
  trip: TripDetail,
  boardSeq: number,
  alightSeq: number,
  access: RouteResult | null,
): LegsResult {
  const ride = transitLeg(trip, boardSeq, alightSeq);
  if (toMs(ride.start.time) < toMs(frontier.time)) {
    return { ok: false, reason: 'That departure is before the end of your plan.' };
  }
  if (!needsConnector(frontier.place, ride.start.place)) return { ok: true, legs: [ride] };
  if (!access) throw new Error('boardingLegs needs a route to reach the stop');

  const connector = pathLeg(frontier, ride.start.place, access);
  if (toMs(connector.end.time) > toMs(ride.start.time)) {
    const minutes = Math.ceil(access.duration_s / 60);
    return {
      ok: false,
      reason: `The ${minutes}-min ${ACCESS_WORDS[access.mode]} to ${ride.start.place.name} arrives after this departure.`,
    };
  }
  return { ok: true, legs: [connector, ride] };
}

/**
 * Planning backwards: the legs that bring you from boardSeq on `trip` to the frontier (the
 * plan's start). A walk or bike ride from the alighting stop comes last when it isn't at the
 * frontier; it leaves as soon as you get off and spare time becomes a wait at the frontier.
 */
export function alightingLegs(
  frontier: Waypoint,
  trip: TripDetail,
  boardSeq: number,
  alightSeq: number,
  access: RouteResult | null,
): LegsResult {
  const ride = transitLeg(trip, boardSeq, alightSeq);
  if (toMs(ride.end.time) > toMs(frontier.time)) {
    return { ok: false, reason: 'That trip arrives after the start of your plan.' };
  }
  if (!needsConnector(ride.end.place, frontier.place)) return { ok: true, legs: [ride] };
  if (!access) throw new Error('alightingLegs needs a route from the stop');

  const connector = pathLeg(ride.end, frontier.place, access);
  if (toMs(connector.end.time) > toMs(frontier.time)) {
    const minutes = Math.ceil(access.duration_s / 60);
    return {
      ok: false,
      reason: `The ${minutes}-min ${ACCESS_WORDS[access.mode]} from ${ride.end.place.name} doesn't get you there in time.`,
    };
  }
  return { ok: true, legs: [ride, connector] };
}
