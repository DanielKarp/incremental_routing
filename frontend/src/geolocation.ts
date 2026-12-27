// Where you are, from the browser, for starting the plan there.

export interface Located {
  lat: number;
  lon: number;
  /** The radius, in metres, the browser is 95% sure you're within. */
  accuracyM: number;
}

// A phone's GPS takes a few seconds outdoors. A fix this old is still where you are, even on a
// train; one from a minute ago may be a station back.
const TIMEOUT_MS = 20_000;
const MAX_AGE_MS = 10_000;
// Beyond this the point may well be a street or two away, so the app says how far off it may be.
const ROUGH_M = 100;

/** Whether this browser can say where you are at all (pages served over HTTPS can). */
export function canLocate(geo: Geolocation | undefined = globalThis.navigator?.geolocation) {
  return !!geo;
}

/** Where you are; rejects with an Error saying, for the start dialog, what went wrong. */
export function locate(
  geo: Geolocation | undefined = globalThis.navigator?.geolocation,
): Promise<Located> {
  if (!geo) return Promise.reject(new Error(locationError(null)));
  return new Promise((resolve, reject) => {
    geo.getCurrentPosition(
      ({ coords }) =>
        resolve({ lat: coords.latitude, lon: coords.longitude, accuracyM: coords.accuracy }),
      (e) => reject(new Error(locationError(e.code))),
      { enableHighAccuracy: true, timeout: TIMEOUT_MS, maximumAge: MAX_AGE_MS },
    );
  });
}

/** Why your location couldn't be found, from GeolocationPositionError's code (null: no API). */
export function locationError(code: number | null): string {
  switch (code) {
    case 1: // PERMISSION_DENIED
      return (
        "This site isn't allowed to see your location. Allow it in the browser's settings for " +
        'the site, or choose the start on the map.'
      );
    case 3: // TIMEOUT
      return 'Finding your location took too long. Try again, or choose the start on the map.';
    case 2: // POSITION_UNAVAILABLE
      return "Your location isn't available right now. Choose the start on the map instead.";
    default:
      return "This browser can't tell where you are. Choose the start on the map instead.";
  }
}

/** "Your location is only known to within 350 m: move the start if it's off." Null if close. */
export function accuracyNote(accuracyM: number): string | null {
  if (!(accuracyM > ROUGH_M)) return null;
  const within =
    accuracyM < 1000
      ? `${Math.round(accuracyM / 50) * 50} m`
      : `${(accuracyM / 1000).toFixed(accuracyM < 10_000 ? 1 : 0)} km`;
  return `Your location is only known to within ${within}: move the start if it's off.`;
}
