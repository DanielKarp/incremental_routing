import { describe, expect, it } from 'vitest';
import { accuracyNote, canLocate, locate, locationError } from './geolocation';

/** A browser's geolocation that answers with a position, or fails with an error code. */
function fakeGeo(answer: { lat: number; lon: number; accuracy: number } | { code: number }) {
  const asked: PositionOptions[] = [];
  const geo = {
    getCurrentPosition(
      ok: PositionCallback,
      fail: PositionErrorCallback,
      options: PositionOptions,
    ) {
      asked.push(options);
      if ('code' in answer) fail({ code: answer.code } as GeolocationPositionError);
      else {
        const { lat, lon, accuracy } = answer;
        ok({ coords: { latitude: lat, longitude: lon, accuracy } } as GeolocationPosition);
      }
    },
  } as unknown as Geolocation;
  return { geo, asked };
}

describe('your location', () => {
  it('comes from the browser, as precisely as it can', async () => {
    const { geo, asked } = fakeGeo({ lat: 37.5574, lon: -121.9764, accuracy: 12 });
    await expect(locate(geo)).resolves.toEqual({ lat: 37.5574, lon: -121.9764, accuracyM: 12 });
    expect(asked[0]).toMatchObject({ enableHighAccuracy: true });
    expect(canLocate(geo)).toBe(true);
  });

  it("says why it can't be had, and what to do instead", async () => {
    await expect(locate(fakeGeo({ code: 1 }).geo)).rejects.toThrow(
      "This site isn't allowed to see your location. Allow it in the browser's settings for " +
        'the site, or choose the start on the map.',
    );
    await expect(locate(fakeGeo({ code: 2 }).geo)).rejects.toThrow(locationError(2));
    await expect(locate(fakeGeo({ code: 3 }).geo)).rejects.toThrow(
      'Finding your location took too long. Try again, or choose the start on the map.',
    );
    await expect(locate(undefined)).rejects.toThrow("This browser can't tell where you are.");
    expect(canLocate(undefined)).toBe(false);
  });

  it('says how far off it may be when that is more than a street or so', () => {
    expect(accuracyNote(12)).toBeNull();
    expect(accuracyNote(100)).toBeNull();
    expect(accuracyNote(340)).toBe(
      "Your location is only known to within 350 m: move the start if it's off.",
    );
    expect(accuracyNote(1234)).toContain('within 1.2 km');
    expect(accuracyNote(25_000)).toContain('within 25 km');
    expect(accuracyNote(Number.NaN)).toBeNull();
  });
});
