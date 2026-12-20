// The stations and lines shown while you choose where to start (Timetable.network()), and the
// stops a query counts as already reached (CallQuery.atStops), on the fixture's timetable.

import { beforeAll, describe, expect, it } from 'vitest';
import { openFixture } from './fixtures/fixture';
import { haversineM } from './geo';
import { TimetableError } from './params';
import { type Timetable, routeTier } from './timetable';

const DELTA = { lat: 37.43, lon: -122.1 };
const DELTA_BUS_BAY = { lat: 37.4302, lon: -122.1003 };

let timetable: Timetable;
beforeAll(async () => {
  timetable = await openFixture();
});

const station = (name: string) => timetable.network().stations.filter((s) => s.name === name);

describe('stations', () => {
  it("group a station's platforms, named after it, its best service first", () => {
    // Delta's train platform and its bus bay, 35 m apart.
    expect(station('Delta Station')).toEqual([
      {
        id: 'tr:DELTA_1',
        name: 'Delta Station',
        lat: 37.43,
        lon: -122.1,
        tier: 'rail',
        agencies: ['Test Rail', 'Test Bus'],
        color: 'E31837',
        stops: ['tr:DELTA_1', 'tr:DELTA_2'],
      },
    ]);
    expect(station('Kilo Station')).toMatchObject([
      { tier: 'bus', stops: ['tr:KILO_A', 'tr:KILO_B'] },
    ]);
  });

  it('keep stops with different names apart, however near', () => {
    // November 1 and 2 are 44 m apart.
    expect(station('November 1')).toMatchObject([{ stops: ['tr:NOV_1'] }]);
    expect(station('November 2')).toMatchObject([{ stops: ['tr:NOV_2'] }]);
  });

  it('leave out stops no trip calls at, and parent stations', () => {
    const stops = timetable.network().stations.flatMap((s) => s.stops);
    expect(stops).not.toContain('tr:DELTA');
    expect(stops).not.toContain('tr:KILO_STN');
    expect(new Set(stops).size).toBe(stops.length);
  });

  it('have every stop within 75 m of their point, so none needs a walk', () => {
    for (const s of timetable.network().stations) {
      for (const id of s.stops) {
        const [stop] = timetable.nearbyStops(s, 75).filter((n) => n.stop_id === id);
        expect(stop, `${id} near ${s.name}`).toBeDefined();
        expect(haversineM(s.lat, s.lon, stop.lat, stop.lon)).toBeLessThanOrEqual(75);
      }
    }
  });

  it('are worked out once', () => {
    expect(timetable.network()).toBe(timetable.network());
  });
});

describe('network lines', () => {
  it('are the rail lines, not the buses, each drawable', () => {
    const { lines } = timetable.network();
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line).toMatchObject({ tier: 'rail', color: 'E31837' });
      expect(line.geometry.length).toBeGreaterThan(1);
    }
  });
});

describe('route tiers', () => {
  it('follow route_type, basic or extended', () => {
    expect([1, 2, 4, 0, 5, 6, 7, 12, 3, 11].map((t) => routeTier(t))).toEqual([
      'rail',
      'rail',
      'ferry',
      'tram',
      'tram',
      'tram',
      'tram',
      'tram',
      'bus',
      'bus',
    ]);
    expect([100, 401, 900, 1000, 1200, 1300, 700, 200].map((t) => routeTier(t))).toEqual([
      'rail',
      'rail',
      'tram',
      'ferry',
      'ferry',
      'tram',
      'bus',
      'bus',
    ]);
  });

  it("count Commute.org's shuttles as buses, whatever their route_type", () => {
    expect(routeTier(2, 'Commute.org Shuttles')).toBe('bus');
    expect(routeTier(2, 'Caltrain')).toBe('rail');
  });
});

describe('stops you are at already', () => {
  it('need no time to get to, leaving', () => {
    // The bus leaves Delta's bus bay, 35 m from the platform, at 08:23.
    const at = { point: DELTA, time: '2026-10-12T08:23' };
    expect(timetable.departures(at).map((c) => c.trip_id)).not.toContain('tr:T_BUS');
    const [bus] = timetable.departures({ ...at, atStops: ['tr:DELTA_1', 'tr:DELTA_2'] });
    expect(bus).toMatchObject({
      trip_id: 'tr:T_BUS',
      stop: { stop_id: 'tr:DELTA_2', access_s: 0 },
    });
    expect(bus.stop.distance_m).toBeGreaterThan(30);
  });

  it('need no time to get from, arriving', () => {
    // The train reaches Delta's platform at 08:20.
    const at = { point: DELTA_BUS_BAY, time: '2026-10-12T08:20' };
    expect(timetable.arrivals(at).map((c) => c.trip_id)).not.toContain('tr:T_MORNING');
    const [train] = timetable.arrivals({ ...at, atStops: ['tr:DELTA_1'] });
    expect(train).toMatchObject({ trip_id: 'tr:T_MORNING', stop: { access_s: 0 } });
  });

  it('must be a list of stop IDs', () => {
    const bad = { point: DELTA, time: '2026-10-12T08:23', atStops: 'tr:DELTA_2' as never };
    expect(() => timetable.departures(bad)).toThrow(TimetableError);
    expect(() => timetable.departures(bad)).toThrow(
      'Invalid at_stops: input should be a valid list of strings.',
    );
  });
});
