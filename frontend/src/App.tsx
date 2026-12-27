import {
  type ChangeEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  api,
  type FeedInfo,
  type Health,
  type LatLon,
  type Network,
  type PathMode,
  type RouteResult,
  type Station,
  type TransitCall,
} from './api';
import { TRIPS_PER_LINE, groupCalls, lineKey } from './callGroups';
import { Itinerary, type LegMessage } from './components/Itinerary';
import { type MapHandle, MapView, type SavedView, type TripPreview } from './components/MapView';
import {
  type AddedLegs,
  NextLeg,
  type PendingPath,
  type TripSelection,
} from './components/NextLeg';
import { ClearDialog } from './components/ClearDialog';
import { PlanSummary } from './components/PlanSummary';
import { PlanTable } from './components/PlanTable';
import { StartPrompt } from './components/StartPrompt';
import { StartSection } from './components/StartSection';
import { TimetableStatus, useTimetableStatus } from './components/TimetableStatus';
import { UndoBar } from './components/UndoBar';
import { lastUpdated, uncoveredOn } from './coverage';
import { DoubleClicks } from './doubleClicks';
import { type Located, accuracyNote, canLocate, locate } from './geolocation';
import { isTypingIn, isUndoKey } from './keys';
import { filterLines } from './lineFilter';
import { type LinePreview, lineCall, linePreviews } from './linePreviews';
import { type ListSpot, listSpot, putListBack } from './listReturn';
import { emptyClick, mapMenuItems } from './mapClicks';
import {
  NEAR_STOP_M,
  alightingLegs,
  boardingLegs,
  connectorEnds,
  estimatedRoute,
  missedTrip,
  namedPlaceNear,
  nudgedPlace,
  pathInfo,
  pathLeg,
  pathLegArriving,
  pinName,
  placeAsNamed,
  previewLine,
  stationAt,
  stationPlace,
  stopChoices,
  stopPlace,
  waitLeg,
} from './plan/build';
import { addedText, parsePlanJson } from './plan/files';
import {
  type EditResult,
  appendLegs,
  findIssues,
  mergeWithNext,
  planEnd,
  planStart,
  prependLegs,
  removeFrom,
  renamePlace,
  samePlace,
  setLegDuration,
  setLegEnd,
  setLegPath,
  setLegStart,
  startsAtAnchor,
  switchMoved,
  withName,
} from './plan/plan';
import { adjacentRide, transferContext, transferNote } from './plan/transfers';
import type { Direction, Leg, LegMode, Place, Plan, Waypoint } from './plan/types';
import {
  CALL_LIMIT,
  LONG_WINDOW_MIN,
  type SearchScope,
  WINDOW_MIN,
  searchRadius,
} from './searchScope';
import { keepFocusInView } from './scroll';
import { loadHistory, loadSession, saveHistory, saveSession } from './storage';
import {
  formatDate,
  formatShortDate,
  formatTime,
  isPlausibleInput,
  localInputToIso,
  nowLocalInput,
  toLocalInput,
} from './time';
import { type TransitSearch, useTransitList } from './transitList';
import { type UndoLabel, type UndoStep, undoText, undoesTime } from './undo';

const NO_LEGS: Leg[] = [];

/** "1 leg", "10 legs". */
const legCount = (n: number) => `${n} ${n === 1 ? 'leg' : 'legs'}`;

// Wide enough for the trip and Next leg side by side; narrower, tabs show one at a time. As in
// styles.css.
const SIDE_BY_SIDE = '(min-width: 1100px)';
const sideBySide = () => window.matchMedia(SIDE_BY_SIDE).matches;
function onWidthChange(onChange: () => void) {
  const query = window.matchMedia(SIDE_BY_SIDE);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}
const NO_PREVIEWS: LinePreview[] = [];
// The undo history can be large, so it's saved this long after it last changed (or when you
// leave the page) rather than at every change, as the plan is.
const HISTORY_SAVE_DELAY_MS = 1000;

async function nearestStop(point: LatLon) {
  try {
    return (await api.nearbyStops(point, NEAR_STOP_M))[0] ?? null;
  } catch {
    return null; // Only used for a default name.
  }
}

/** A walk or bike route, or a straight-line estimate when the router fails, and why. */
interface Routed {
  route: RouteResult;
  fallback: string | null;
}

/** The list of lines as you left it for the stop chooser, and the map then (see backToList). */
interface ListLeft {
  spot: ListSpot;
  view: SavedView | null;
}

async function routeWithFallback(m: PathMode, from: Place, to: Place): Promise<Routed> {
  try {
    return { route: await api.route(m, from, to), fallback: null };
  } catch (e) {
    return {
      route: estimatedRoute(m, from, to),
      fallback: `Routing unavailable (${(e as Error).message}); using a straight-line estimate.`,
    };
  }
}

export function App() {
  const [saved] = useState(loadSession);
  const [health, setHealth] = useState<Health | null>(null);
  const [feeds, setFeeds] = useState<FeedInfo[]>([]);

  // The point the plan grows from. Editable until the first leg is added.
  const [anchorPlace, setAnchorPlace] = useState<Place | null>(saved?.anchor ?? null);
  const [timeInput, setTimeInput] = useState(saved?.timeInput ?? nowLocalInput());
  // Move was clicked: the next click on the map moves the start there.
  const [movingAnchor, setMovingAnchor] = useState(false);
  // Each start point set counts up, and so does each change to the plan: once there are legs,
  // the start's name is the plan's, so a stop's name looked up for it before then comes too late.
  const anchorRequest = useRef(0);
  // Once legs exist the plan lives here; earlier versions are kept for undo, across reloads.
  const [committed, setCommitted] = useState<Plan | null>(saved?.plan ?? null);
  const [history, setHistory] = useState<UndoStep[]>(() => (saved ? loadHistory(saved.plan) : []));

  // Building the next leg.
  const [direction, setDirection] = useState<Direction>(saved?.direction ?? 'forward');
  const [mode, setMode] = useState<LegMode>('transit');
  const [radiusM, setRadiusM] = useState(500);
  // How you get to (or from) the stop for a transit leg.
  const [access, setAccess] = useState<PathMode>('walk');
  // What's typed in Filter lines, and whether the list looks 3 hours ahead (or back) rather
  // than one. Both are for one end of the plan (see listFor).
  const [lineFilter, setLineFilter] = useState('');
  const [longWindow, setLongWindow] = useState(false);
  const [selection, setSelection] = useState<TripSelection | null>(null);
  // The line pointed at in the list (highlighted on the map), the one it rested on (framed on
  // the map), and those pointed at on the map (marked in the list).
  const [listHover, setListHover] = useState<string | null>(null);
  const [listDwell, setListDwell] = useState<string | null>(null);
  const [mapHover, setMapHover] = useState<string[]>([]);
  const [pending, setPending] = useState<PendingPath | null>(null);
  // Each walk or bike route asked for counts up, so only the latest answer is used.
  const pathRequest = useRef(0);
  // The point last clicked for a walk or bike leg, while its route is on its way (see chooseMode).
  const picking = useRef<{ request: number; point: LatLon } | null>(null);
  // Each trip picked counts up too, so a trip that comes after you've moved on isn't shown.
  const tripRequest = useRef(0);
  const [waitMinutes, setWaitMinutes] = useState(10);
  // The mode chosen before Wait, which Next leg goes back to once the wait is added.
  const modeBeforeWait = useRef<LegMode>('transit');
  // The walk or bike ride to the stop of the trip picked (from it, planning backwards). It's
  // routed as soon as the trip is picked, so the stop list can say if it misses the trip, and
  // choosing a stop uses it. Kept for the next pick at the same stop, unless it's an estimate.
  const connector = useRef<{ key: string; routed: Promise<Routed>; estimated?: boolean } | null>(
    null,
  );
  const [connectorDone, setConnectorDone] = useState<{ key: string; routed: Routed } | null>(null);
  // Where the list of lines was when a trip was picked from it, and the map's view then. Back
  // from the stop chooser puts both back; anything else that leaves it forgets them.
  const listLeft = useRef<ListLeft | null>(null);
  // Back was chosen: the list is put back as soon as it shows.
  const [returning, setReturning] = useState<ListLeft | null>(null);

  // How many requests are under way (see run). They can overlap: a point routed by bike, say,
  // and then by walk again before the first answer comes.
  const [requests, setRequests] = useState(0);
  const busy = requests > 0;
  // What's gone wrong, or is worth knowing: about the app or a file you opened (at the top of
  // the sidebar), about what you're doing under Next leg (shown there), or about one leg.
  const [alert, setAlert] = useState<{ text: string; tone: 'error' | 'notice' } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [legMessage, setLegMessage] = useState<LegMessage | null>(null);
  // What the last add under Next leg was (and its legs), said there until the plan next changes.
  const [added, setAdded] = useState<(AddedLegs & { legIds: string[] }) | null>(null);
  const addCount = useRef(0);
  const [showSummary, setShowSummary] = useState(false);
  // Clear plan's question: the legs only, or the start too?
  const [askClear, setAskClear] = useState(false);
  // Before there's a start (a first visit, or after clearing it), the start dialog asks for one;
  // once you've chosen to pick the place on the map, a banner over it says so. Either way the
  // rest of the app waits.
  const [pickingStart, setPickingStart] = useState(false);
  // Waiting for the browser to say where you are, for "Use my location", and its answer.
  const [locating, setLocating] = useState(false);
  const [located, setLocated] = useState<Located | null>(null);
  // A picture of the map for the summary and print: undefined while drawing, null if none.
  const [mapImage, setMapImage] = useState<string | null | undefined>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const mapRef = useRef<MapHandle>(null);
  // The Next leg pane, whose list comes back as you left it (listReturn.ts).
  const panel = useRef<HTMLElement>(null);
  const split = useSyncExternalStore(onWidthChange, sideBySide);
  // On a narrower screen, the pane its tab shows: Next leg unless you chose the trip.
  const [tab, setTab] = useState<'trip' | 'next'>('next');

  // The timetable starts loading with the page (see api.ts); the departures wait for it.
  const timetable = useTimetableStatus();
  useEffect(() => {
    api
      .health()
      .then(setHealth)
      .catch((e: Error) =>
        setAlert({ text: `Walk and bike routing isn't set up: ${e.message}`, tone: 'error' }),
      );
  }, []);
  // Each feed's dates come with the timetable, once it's in (perhaps only after Try again).
  useEffect(() => {
    if (timetable === 'ready') void api.feeds().then(setFeeds);
  }, [timetable]);

  useEffect(() => {
    saveSession({ anchor: anchorPlace, timeInput, plan: committed, direction });
    setMapImage(null); // Any earlier picture of the plan is out of date.
  }, [anchorPlace, timeInput, committed, direction]);

  useEffect(() => {
    let unsaved = true;
    const save = () => {
      if (unsaved) saveHistory(history, committed);
      unsaved = false;
    };
    const timer = setTimeout(save, HISTORY_SAVE_DELAY_MS);
    const onHide = () => document.visibilityState === 'hidden' && save();
    window.addEventListener('pagehide', save);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pagehide', save);
      document.removeEventListener('visibilitychange', onHide);
    };
  }, [history, committed]);

  useEffect(() => {
    if (!showSummary) return;
    setMapImage(undefined);
    let current = true;
    mapRef.current?.snapshot().then((image) => current && setMapImage(image));
    return () => {
      current = false;
    };
  }, [showSummary]);

  const anchorTime = useMemo(
    // Not while the field is half-typed or cleared, or its year is still being typed.
    () => (isPlausibleInput(timeInput) ? localInputToIso(timeInput) : null),
    [timeInput],
  );

  const plan: Plan | null = useMemo(() => {
    if (committed) return committed;
    if (!anchorPlace || !anchorTime) return null;
    return { anchor: { place: anchorPlace, time: anchorTime }, legs: [] };
  }, [committed, anchorPlace, anchorTime]);

  const issues = useMemo(() => (plan ? findIssues(plan) : []), [plan]);
  const forward = direction === 'forward';
  const frontier = plan ? (forward ? planEnd(plan) : planStart(plan)) : null;
  const pathMode = mode === 'walk' || mode === 'bike';
  // What a click on empty map does: set (or move) the point the plan grows from, pick a walk or
  // bike end point, or open the map's menu there.
  const needsStart = !committed && !anchorPlace;
  const startDialog = needsStart && !pickingStart;

  const onEmptyClick = emptyClick({
    hasStart: !!anchorPlace,
    movingStart: movingAnchor,
    pathMode,
  });
  // While you choose where to start, the map shows the stations to start from, and the rail and
  // ferry lines between them. They're found once, the first time.
  const choosingStart = onEmptyClick === 'start' && !committed;
  const [network, setNetwork] = useState<Network | null>(null);
  const wantNetwork = choosingStart && !network && timetable !== 'failed';
  useEffect(() => {
    if (!wantNetwork) return;
    let current = true;
    api.network().then(
      (found) => current && setNetwork(found),
      () => {}, // The timetable says why it can't be had; the map just shows no stations.
    );
    return () => {
      current = false;
    };
  }, [wantNetwork]);

  const day = timeInput.slice(0, 10);
  const uncovered = committed || anchorTime ? uncoveredOn(feeds, day) : [];
  // When the timetable was last built from 511's feed (weekly), for the footer.
  const updated = lastUpdated(feeds);
  const updatedTitle =
    updated && `Timetable built from 511.org's feed ${formatDate(updated)}, ${formatTime(updated)}`;

  // The ride you'd change from (forwards) or to (backwards), for transfer rules.
  const ride = plan ? adjacentRide(plan, direction) : null;

  // The line filter and the longer window are kept while you go into the stop chooser and back
  // or change the radius, but not once the plan's end (or start, backwards) moves to another
  // place, or you plan from the other end. Before the first leg that's the start point, which
  // stays put while you type a time.
  const at = frontier?.place ?? anchorPlace;
  const listFor = at && JSON.stringify([direction, at.lat, at.lon]);
  const [filterFor, setFilterFor] = useState(listFor);
  if (filterFor !== listFor) {
    setFilterFor(listFor);
    setLineFilter('');
    setLongWindow(false);
  }

  // While Transit is chosen, the departures (or arrivals) near the frontier are listed, and
  // found again whenever anything they depend on changes.
  const onIt = ride?.transit;
  const scope: SearchScope | null = frontier && {
    direction,
    time: frontier.time,
    radiusM: searchRadius(radiusM),
    windowMin: longWindow ? LONG_WINDOW_MIN : WINDOW_MIN,
  };
  const transitSearch: TransitSearch | null =
    mode === 'transit' && frontier && scope && timetable !== 'failed'
      ? {
          direction,
          query: {
            point: { lat: frontier.place.lat, lon: frontier.place.lon },
            time: frontier.time,
            radiusM: scope.radiusM,
            windowMin: scope.windowMin,
            access,
            transfer: transferContext(ride, direction),
            perRoute: TRIPS_PER_LINE,
            limit: CALL_LIMIT,
            // At a station you picked, its platforms are no walk away.
            atStops: frontier.place.stationStops,
          },
          // Don't offer the trip you're already on at this end of the plan.
          skip: onIt && { tripId: onIt.tripId, serviceDate: onIt.serviceDate },
        }
      : null;
  const transit = useTransitList(transitSearch);
  const calls = transit.calls;

  const listing = forward ? 'departures' : 'arrivals';
  const lines = useMemo(() => (calls ? groupCalls(calls, listing) : []), [calls, listing]);
  // Those that Filter lines lets through, in the list and on the map.
  const shownLines = useMemo(() => filterLines(lines, lineFilter), [lines, lineFilter]);
  // The lines are on the map while the list is showing; a chosen trip takes their place.
  const previews = useMemo(
    () =>
      selection
        ? NO_PREVIEWS
        : linePreviews(shownLines, listing, transit.paths, access, (call) =>
            transferNote(call, ride, direction),
          ),
    [selection, shownLines, listing, transit.paths, access, ride, direction],
  );
  // A row pointed at may have been filtered out since; its mouse-leave event never comes.
  const shown = (key: string | null) => (key && previews.some((p) => p.key === key) ? key : null);

  const tripPreview: TripPreview | null = useMemo(() => {
    if (!selection) return null;
    const { call, trip } = selection;
    const seq = call.stop_sequence;
    const choices = new Set(stopChoices(trip, seq, direction).map((s) => s.stop_sequence));
    return {
      color: trip.route.color,
      stops: trip.stops
        .filter((s) => (direction === 'forward' ? s.stop_sequence >= seq : s.stop_sequence <= seq))
        .map((s) => ({
          lat: s.stop.lat,
          lon: s.stop.lon,
          name: s.stop.name,
          sequence: s.stop_sequence,
          time: direction === 'forward' ? s.arrival : s.departure,
          choosable: choices.has(s.stop_sequence),
        })),
      line: previewLine(trip, seq, direction),
    };
  }, [selection, direction]);

  const closeSummary = useCallback(() => setShowSummary(false), []);

  function resetBuilder() {
    setSelection(null);
    listLeft.current = null;
    setReturning(null);
    setPending(null);
    pathRequest.current++; // A walk or bike route still on its way is no longer wanted.
    tripRequest.current++; // Nor is a trip.
    // The rows pointed at may be gone; their mouse-leave events never come.
    setListHover(null);
    setListDwell(null);
    setMapHover([]);
  }

  /**
   * A new action starts: what was said about the last one goes, under Next leg and under a leg.
   * Not inside commit(), which would drop a notice the same action has just given.
   */
  function clearMessages() {
    setError(null);
    setNotice(null);
    setLegMessage(null);
  }

  /** Say why a change to a leg was refused, under that leg (or under Next leg if it's gone). */
  function refuseLeg(legId: string, text: string) {
    if (plan?.legs.some((l) => l.id === legId)) setLegMessage({ legId, text, tone: 'error' });
    else setError(text);
  }

  /**
   * Keep the plan as it is now, start point and time included, so Undo can bring it back.
   * `label` names the change about to be made: the button then reads "Undo <label>". Call it
   * before changing the start of a plan without legs; changes to legs go through commit.
   */
  function remember(label: UndoLabel) {
    // While the time can't be read there's no plan, but a move of the start is kept all the
    // same: undoing it doesn't set the time back (see undoesTime), so any time will do.
    const before: Plan | null =
      plan ??
      (anchorPlace && !undoesTime(label)
        ? { anchor: { place: anchorPlace, time: new Date().toISOString() }, legs: [] }
        : null);
    if (before) setHistory((h) => [...h, { label, plan: before }]);
  }

  /**
   * Make `next` the plan, after a change named `label`. Undo goes back to the plan before.
   * What you were doing under Next leg starts over, unless the change moves nothing (a rename).
   */
  function commit(next: Plan, label: UndoLabel, { movesNothing = false } = {}) {
    if (!plan) return;
    remember(label);
    anchorRequest.current++;
    setCommitted(next.legs.length ? next : null);
    // Renaming places renames the start point too.
    setAnchorPlace(next.anchor.place);
    // Once there are legs the start stays put.
    setMovingAnchor(false);
    if (movesNothing) return;
    resetBuilder();
    setAdded(null); // Said only until the plan next changes.
  }

  /**
   * Commit legs added under Next leg (`legs`, already in `next`). Next leg says what they were
   * and comes back into view (see NextLeg).
   */
  function commitAdd(next: Plan, legs: Leg[]) {
    commit(next, 'add');
    setAdded({ id: ++addCount.current, text: addedText(legs), legIds: legs.map((l) => l.id) });
  }

  /**
   * Undo the latest change, or from a click on Undo, `step`: the change the button named as you
   * pressed it. A name or time saved as you left its field for the button is undone with it.
   */
  function undo(step = history[history.length - 1]) {
    const at = history.lastIndexOf(step);
    if (at < 0) return;
    const previous = step.plan;
    clearMessages();
    setHistory((h) => h.slice(0, at));
    anchorRequest.current++; // Names, or your location, on their way for the start before.
    setCommitted(previous.legs.length ? previous : null);
    // The start point may differ (after undoing an import, a rename or a move), so restore it
    // too. Its time as well, unless that has changed since by itself (see undoesTime).
    setAnchorPlace(previous.anchor.place);
    if (undoesTime(step.label)) setTimeInput(toLocalInput(previous.anchor.time));
    if (step.direction) setDirection(step.direction);
    setMovingAnchor(false);
    resetBuilder();
    setAdded(null);
  }

  // Ctrl+Z (Cmd+Z on a Mac) undoes too, but not in a field, which keeps its own undo, nor while
  // the summary is open over the plan or a request is under way. Holding the keys down undoes
  // one step, not one for each repeat.
  const undoKey = useRef<() => void>(undefined);
  // Escape steps back out of what you're doing: it cancels moving the start, or else a walk or
  // bike leg waiting to be added, or else it leaves the stop chooser for the list of lines. It
  // closes an open menu on the map first, and the summary next (they mark the key as used), and
  // it's left to a field that has focus. It returns whether it did anything.
  const escapeKey = useRef<() => boolean>(undefined);
  useEffect(() => {
    undoKey.current = () => !showSummary && !askClear && !busy && undo();
    escapeKey.current = () => {
      // A dialog takes Escape itself.
      if (showSummary || askClear || startDialog) return false;
      if (needsStart) {
        setPickingStart(false); // Back to the start dialog from the map.
        return true;
      }
      if (movingAnchor) setMovingAnchor(false);
      else if (pending) cancelPending();
      else if (selection && !busy) backToList();
      else return false;
      return true;
    };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isTypingIn(e.target)) return;
      if (e.key === 'Escape') {
        if (escapeKey.current?.()) e.preventDefault();
        return;
      }
      if (!isUndoKey(e)) return;
      e.preventDefault();
      if (!e.repeat) undoKey.current?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  // The second click of a double-click only goes where the first one did (see DoubleClicks), so
  // it can't do whatever the first click put under the pointer. It's stopped before anything
  // else sees it.
  useEffect(() => {
    const clicks = new DoubleClicks();
    const onClick = (e: MouseEvent) => {
      if (!clicks.strays(e)) return;
      e.stopPropagation();
      e.preventDefault();
    };
    window.addEventListener('click', onClick, true);
    return () => window.removeEventListener('click', onClick, true);
  }, []);

  /** Remove every leg but keep the start point. Undo brings them back. */
  /** Clear the legs, and with `start` the start's place and time too (then the start dialog). */
  function clear(start = false) {
    setAskClear(false);
    if (!plan) return;
    clearMessages();
    // Undo plans from the end you were at again.
    setHistory((h) => [...h, { label: 'clear plan', plan, direction }]);
    setCommitted(null);
    // A plan without legs starts forwards, as after a reload.
    setDirection('forward');
    resetBuilder();
    setAdded(null);
    // Even when the plan ended where it started.
    setLineFilter('');
    setLongWindow(false);
    // Undo brings the start back with the legs (the step holds the plan, start and all).
    if (start) {
      setAnchorPlace(null);
      setTimeInput(nowLocalInput());
      setMovingAnchor(false);
      setPickingStart(false);
    }
  }

  /** Runs an action that waits for the timetable or the router; `fail` says what went wrong. */
  async function run(task: () => Promise<void>, fail: (reason: string) => void = setError) {
    setRequests((n) => n + 1);
    setAlert(null);
    clearMessages();
    try {
      await task();
    } catch (e) {
      fail((e as Error).message);
    } finally {
      setRequests((n) => n - 1);
    }
  }

  function pickOnMap(point: LatLon) {
    if (onEmptyClick === 'start') moveAnchor(point);
    else if (onEmptyClick === 'path' && !busy) void choosePathPoint(point);
  }

  /**
   * Set the point the plan grows from, or move it there before the first leg: from Move, the
   * map's menu or by dragging its pin. Undo puts it back. False if it can't move now.
   */
  function moveAnchor(point: LatLon): boolean {
    if (committed || busy) return false;
    clearMessages();
    remember('move start');
    void chooseAnchor(point);
    return true;
  }

  /**
   * Start at a station clicked on the map (or move the start there): at its point and named
   * after it, with no walk to any of its platforms. Undo puts the start back.
   */
  function startAtStation(station: Station) {
    if (committed || busy) return;
    clearMessages();
    remember('move start');
    anchorRequest.current++; // A stop's name on its way for an earlier point isn't wanted now.
    setAnchorPlace(stationPlace(station));
    setMovingAnchor(false);
    resetBuilder();
  }

  /**
   * Start where you are (or move the start there, before the first leg): at the station you're
   * at, if there's one within SAME_PLACE_M (see stationAt), else at your spot, named as a click
   * there would be. Undo puts the start back.
   */
  async function startHere() {
    if (committed || busy || locating) return;
    clearMessages();
    setAlert(null);
    // Nothing waits meanwhile: the browser can take a while, and if the start is chosen on the
    // map (or anything else moves it) before it answers, the answer isn't wanted.
    const asked = anchorRequest.current;
    setLocating(true);
    try {
      const here = await locate();
      if (asked === anchorRequest.current) setLocated(here);
    } catch (e) {
      if (asked === anchorRequest.current) setAlert({ text: (e as Error).message, tone: 'error' });
    } finally {
      setLocating(false);
    }
  }

  // Where you are, acted on at the next render, with the plan as it is by then.
  useEffect(() => {
    if (!located) return;
    setLocated(null);
    if (committed) return;
    remember('move start');
    setPickingStart(false);
    mapRef.current?.showPoint(located);
    void chooseAnchor(located, { snap: true });
    const note = accuracyNote(located.accuracyM);
    if (note) setAlert({ text: note, tone: 'notice' });
  });

  /** The stations, as the map has them, or from the timetable (which keeps them once found). */
  async function knownStations(): Promise<Station[]> {
    if (network) return network.stations;
    try {
      const found = await api.network();
      setNetwork(found);
      return found.stations;
    } catch {
      return []; // Without the timetable there's no station to start at.
    }
  }

  async function chooseAnchor(point: LatLon, { snap = false } = {}) {
    // Nudged, it keeps a name you gave it; otherwise it's named after a stop nearby.
    const nudged = nudgedPlace(anchorPlace, point);
    const provisional: Place = nudged ?? { ...point, name: pinName(point) };
    const request = ++anchorRequest.current;
    setAnchorPlace(provisional);
    setMovingAnchor(false);
    resetBuilder();
    if (nudged) return;
    // From your location, at a station: the start is the station, as if it were clicked.
    const station = snap ? stationAt(await knownStations(), point) : null;
    if (station) {
      if (request === anchorRequest.current) {
        setAnchorPlace((current) => (current === provisional ? stationPlace(station) : current));
      }
      return;
    }
    const nearest = await nearestStop(point);
    // Name it after a nearby stop, unless it has been renamed or moved, or legs added, meanwhile.
    if (nearest && request === anchorRequest.current) {
      setAnchorPlace((current) =>
        current === provisional ? { ...provisional, name: pinName(point, nearest) } : current,
      );
    }
  }

  /**
   * A walk or bike route between the frontier and a place, in the direction of travel, and why
   * it's only estimated if it is. Next leg says that only if the route is still wanted.
   */
  function routeAtFrontier(from: Plan, m: PathMode, place: Place): Promise<Routed> {
    const frontierPlace = (forward ? planEnd(from) : planStart(from)).place;
    return forward
      ? routeWithFallback(m, frontierPlace, place)
      : routeWithFallback(m, place, frontierPlace);
  }

  /**
   * A walk or bike route between the frontier and a point, named after a place you named in
   * the plan nearby (see namedPlaceNear), or else after a nearby stop.
   */
  async function pathToPoint(
    from: Plan,
    m: PathMode,
    point: LatLon,
  ): Promise<{ path: PendingPath; fallback: string | null }> {
    const named = namedPlaceNear(from, point, direction);
    const [{ route, fallback }, nearest] = await Promise.all([
      routeAtFrontier(from, m, named ?? point),
      named ? null : nearestStop(point),
    ]);
    const place = named ?? { ...point, name: pinName(point, nearest) };
    return { path: { mode: m, place, route, point }, fallback };
  }

  /** Adds a walk or bike leg between the frontier and its place. */
  function addPath(to: Plan, { place, route }: PendingPath) {
    const leg = forward
      ? pathLeg(planEnd(to), place, route)
      : pathLegArriving(place, planStart(to), route);
    commitAdd(forward ? appendLegs(to, [leg]) : prependLegs(to, [leg]), [leg]);
  }

  const choosePathPoint = (point: LatLon, m: LegMode = mode) =>
    run(async () => {
      if (!plan || (m !== 'walk' && m !== 'bike')) return;
      const request = ++pathRequest.current;
      picking.current = { request, point };
      const { path, fallback } = await pathToPoint(plan, m, point);
      // Not if you've picked another point, changed mode or added a leg meanwhile.
      if (request !== pathRequest.current) return;
      picking.current = null;
      setPending(path);
      setNotice(fallback);
    });

  /** The point picked for a walk or bike leg, routed the other way, keeping its name. */
  const reroutePending = (picked: PendingPath, m: PathMode) =>
    run(async () => {
      if (!plan) return;
      const request = ++pathRequest.current;
      const { route, fallback } = await routeAtFrontier(plan, m, picked.place);
      if (request !== pathRequest.current) return;
      // The name may have been edited meanwhile, so only the route and mode change.
      setPending((p) => p && { ...p, mode: m, route });
      setNotice(fallback);
    });

  /**
   * Adds the walk or bike leg set up in the card, named as it is there. A point put on the other
   * end of the plan and named otherwise goes back where you clicked (see placeAsNamed), and is
   * routed there first.
   */
  function addPending() {
    if (!plan || !pending || busy || pending.mode !== mode) return;
    const at = placeAsNamed(plan, pending.place, pending.point);
    const typed = at.name?.trim();
    // A name cleared in the card is named after its coordinates, which aren't yours.
    const named = typed ? { ...at, name: typed } : withName(at, '');
    const place = { ...named, name: named.name || pinName(named) };
    if (at === pending.place) {
      addPath(plan, { ...pending, place });
      return;
    }
    void run(async () => {
      const request = ++pathRequest.current;
      const { route, fallback } = await routeAtFrontier(plan, pending.mode, place);
      if (request !== pathRequest.current) return; // Cancelled meanwhile.
      addPath(plan, { ...pending, place, route });
      setNotice(fallback);
    });
  }

  function cancelPending() {
    clearMessages(); // Such as that its route is only estimated.
    setPending(null);
    pathRequest.current++;
  }

  /** From the map's menu: walk or bike there (or from there), added at once. */
  const addPathAt = (m: PathMode, point: LatLon) =>
    run(async () => {
      if (!plan) return;
      const { path, fallback } = await pathToPoint(plan, m, point);
      addPath(plan, path);
      setNotice(fallback);
    });

  // What the map's menu offers (on a right-click, or a click that picks nothing): moving the
  // start before the first leg, and walking or biking there, following the direction. Nothing
  // while the summary covers the map, so a menu left open there closes (see MapView).
  const mapMenu = showSummary
    ? []
    : mapMenuItems({
        startMovable: !!anchorPlace && !committed,
        canAddLegs: !!plan,
        direction,
      });

  /**
   * Choose the mode under Next leg. With a point picked for a walk or bike leg, switching
   * between Walk and Bike routes that point again: the one you clicked last, even while its
   * route is on its way. Anything else starts the leg over, and the mode you're in already
   * changes nothing.
   */
  function chooseMode(m: LegMode) {
    if (m === mode) return;
    clearMessages();
    if (m === 'wait') modeBeforeWait.current = mode;
    const clicked = picking.current?.request === pathRequest.current ? picking.current.point : null;
    setMode(m);
    resetBuilder(); // Which also drops a route still on its way.
    if (m !== 'walk' && m !== 'bike') return;
    if (pending) setPending(pending); // Shown, but not added, until it's routed for this mode.
    if (clicked) void choosePathPoint(clicked, m);
    else if (pending && pending.mode !== m) void reroutePending(pending, m);
  }

  /** From the Wait panel. Next leg then goes back to the mode you had before Wait. */
  function addWait(minutes: number) {
    if (!plan || !(minutes > 0) || busy) return;
    clearMessages();
    const seconds = Math.round(minutes * 60);
    const leg = forward
      ? waitLeg(planEnd(plan), seconds, 'forward')
      : waitLeg(planStart(plan), seconds, 'backward');
    commitAdd(forward ? appendLegs(plan, [leg]) : prependLegs(plan, [leg]), [leg]);
    setMode(modeBeforeWait.current);
  }

  /** The walk or bike ride between the frontier and a trip's stop, if one is needed. */
  function connectorFor(call: TransitCall, at: Waypoint | null = frontier) {
    const ends = at && connectorEnds(at.place, stopPlace(call.stop), direction);
    if (!ends) return null;
    const key = JSON.stringify([access, ends.from.lat, ends.from.lon, ends.to.lat, ends.to.lon]);
    return { ...ends, key };
  }

  /** Starts routing the connection to (or from) a trip's stop, or reuses one for that stop. */
  function routeConnector(call: TransitCall) {
    const c = connectorFor(call);
    if (!c) return;
    const known = connector.current;
    if (known?.key === c.key && !known.estimated) return;
    const entry: { key: string; routed: Promise<Routed>; estimated?: boolean } = {
      key: c.key,
      routed: routeWithFallback(access, c.from, c.to),
    };
    connector.current = entry;
    void entry.routed.then((routed) => {
      // An estimate is used for this pick, but the next one tries the router again.
      entry.estimated = !!routed.fallback;
      if (connector.current === entry) setConnectorDone({ key: c.key, routed });
    });
  }

  const chooseCall = (call: TransitCall) => {
    // From the list or the map, rather than instead of the trip being chosen: Back comes back to
    // the list and the map as they are now.
    if (!selection && panel.current) {
      listLeft.current = {
        spot: listSpot(panel.current, lineKey(call)),
        view: mapRef.current?.saveView() ?? null,
      };
    }
    // The stops are listed without waiting for this route.
    routeConnector(call);
    const request = ++tripRequest.current;
    return run(async () => {
      const trip = await api.trip(call.trip_id, call.service_date);
      // Not if you've changed mode or direction, or picked another trip, meanwhile.
      if (request !== tripRequest.current) return;
      setSelection({ call, trip });
      // The rows pointed at are gone now; their mouse-leave events never come.
      setListHover(null);
      setListDwell(null);
      setMapHover([]);
    });
  };

  /**
   * From the stop chooser back to the list of lines, scrolled as you left it, with the row of
   * the line you picked focused. The map eases back to where it was, unless you've moved it.
   */
  function backToList() {
    if (!selection || busy) return;
    clearMessages();
    setSelection(null);
    const left = listLeft.current;
    listLeft.current = null;
    if (!left) return;
    setReturning(left);
    if (left.view) mapRef.current?.restoreView(left.view);
  }

  // The list is put back once it's on the page again: straight after Back, or once it has been
  // found again. Restoring its scroll doesn't frame a line on the map (see hoverIntent).
  useLayoutEffect(() => {
    if (!returning || selection || !calls || !panel.current) return;
    putListBack(panel.current, returning.spot);
    setReturning(null);
  }, [returning, selection, calls]);

  /**
   * A line picked by name, in the list or on the map: its next trip (or last arrival). Only one
   * that Filter lines lets through.
   */
  function chooseLine(key: string) {
    const group = shownLines.find((l) => l.key === key);
    if (group && !busy) void chooseCall(lineCall(group, listing));
  }

  // The route to (or from) the picked trip's stop, once it's known, and whether it misses the
  // trip; if so, the stop list offers the line's trip it does make.
  const pickedConnector = selection ? connectorFor(selection.call) : null;
  const pickedRoute =
    pickedConnector && connectorDone?.key === pickedConnector.key ? connectorDone.routed : null;
  const missed = selection && frontier && pickedRoute ? missedCall(selection.call) : null;

  function missedCall(call: TransitCall) {
    if (!frontier || !pickedRoute) return null;
    const same = (c: TransitCall) =>
      c.trip_id === call.trip_id &&
      c.service_date === call.service_date &&
      c.stop_sequence === call.stop_sequence;
    const line = lines.find((l) => l.calls.some(same))?.calls ?? [call];
    return missedTrip(frontier, call, line, pickedRoute.route, direction);
  }

  const chooseStop = (stopSequence: number) =>
    run(async () => {
      if (!plan || !selection) return;
      const { call, trip } = selection;
      const at = forward ? planEnd(plan) : planStart(plan);
      // The route found when the trip was picked, or one found now.
      const c = connectorFor(call, at);
      let routed: Routed | null = null;
      if (c) {
        const known = connector.current;
        routed = await (known?.key === c.key
          ? known.routed
          : routeWithFallback(access, c.from, c.to));
        if (routed.fallback) setNotice(routed.fallback);
      }
      const result = forward
        ? boardingLegs(at, trip, call.stop_sequence, stopSequence, routed?.route ?? null)
        : alightingLegs(at, trip, stopSequence, call.stop_sequence, routed?.route ?? null);
      if (!result.ok) setError(result.reason);
      else {
        const next = forward ? appendLegs(plan, result.legs) : prependLegs(plan, result.legs);
        commitAdd(next, result.legs);
      }
    });

  /**
   * Rename a place everywhere it appears in the plan, as one step for Undo. Nothing moves, so
   * what you're doing under Next leg carries on: the stop chooser stays open, and a walk or bike
   * leg waiting to be added stays, as does what was added last. So a click on Add, which saves
   * the name as it leaves the field, still lands on Add.
   */
  function rename(place: Place, name: string) {
    if (!committed) return;
    clearMessages();
    const next = renamePlace(committed, place, name);
    commit(next, 'rename', { movesNothing: true });
    // What Next leg says was added, and a leg waiting to go to that place, take the new name.
    setAdded(
      (a) => a && { ...a, text: addedText(next.legs.filter((l) => a.legIds.includes(l.id))) },
    );
    setPending((p) =>
      p && samePlace(p.place, place) ? { ...p, place: withName(p.place, name) } : p,
    );
  }

  /** Commit an edit to a leg, or say under the leg why it was refused and return that. */
  function applyEdit(result: EditResult, label: UndoLabel, legId: string): string | null {
    clearMessages();
    if (!result.ok) {
      refuseLeg(legId, result.reason);
      return result.reason;
    }
    commit(result.plan, label);
    return null;
  }

  /**
   * Re-route a walk or bike leg the other way: walk <-> bike, keeping its place in the plan.
   * Under the leg it says why it can't, or what else moved, or that the route is estimated.
   */
  const switchMode = (legId: string) =>
    run(
      async () => {
        const leg = plan?.legs.find((l) => l.id === legId);
        if (!plan || !leg || (leg.mode !== 'walk' && leg.mode !== 'bike')) return;
        const other = leg.mode === 'walk' ? 'bike' : 'walk';
        const { route, fallback } = await routeWithFallback(other, leg.start.place, leg.end.place);
        const label = other === 'bike' ? 'switch to bike' : 'switch to walk';
        const result = setLegPath(plan, legId, other, pathInfo(route));
        if (!result.ok) {
          refuseLeg(legId, result.reason);
          return;
        }
        commit(result.plan, label);
        const said = [fallback, switchMoved(plan, result.plan, legId)].filter(Boolean).join(' ');
        if (said) setLegMessage({ legId, text: said, tone: 'warning' });
      },
      (reason) => refuseLeg(legId, reason),
    );

  function openSummary() {
    resetBuilder(); // So the map picture shows just the plan (the line previews hide too).
    setShowSummary(true);
  }

  async function openPlanFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ''; // So choosing the same file again still triggers a change.
    if (!file) return;
    const parsed = parsePlanJson(await file.text());
    clearMessages();
    if (!parsed.ok) {
      setAlert({ text: parsed.reason, tone: 'error' });
      return;
    }
    // The history of the plan you had is dropped, but Undo can still bring that plan back.
    setHistory(plan ? [{ label: 'open plan', plan }] : []);
    setCommitted(parsed.plan.legs.length ? parsed.plan : null);
    setAnchorPlace(parsed.plan.anchor.place);
    setTimeInput(toLocalInput(parsed.plan.anchor.time));
    setMovingAnchor(false);
    resetBuilder();
    setAdded(null);
    setLineFilter('');
    setLongWindow(false);
    setAlert({ text: `Opened ${file.name}.`, tone: 'notice' });
  }

  // Where and when the plan starts: a form under Next leg until the first leg is added, then
  // the first line of the trip.
  const startSection = (
    <StartSection
      anchor={anchorPlace}
      timeInput={timeInput}
      locked={!!committed}
      anchorTime={committed?.anchor.time}
      plannedFrom={!!committed && !startsAtAnchor(committed)}
      moving={movingAnchor}
      onName={(name) => setAnchorPlace((p) => (p ? withName(p, name) : p))}
      onRename={(name) => committed && rename(committed.anchor.place, name)}
      busy={busy}
      onTime={(value) => {
        setTimeInput(value);
        clearMessages();
        resetBuilder();
      }}
      onMove={() => setMovingAnchor(true)}
      onCancelMove={() => setMovingAnchor(false)}
      onUseLocation={canLocate() ? () => void startHere() : undefined}
      locating={locating}
      onNow={() => {
        setTimeInput(nowLocalInput());
        clearMessages();
        resetBuilder();
      }}
    />
  );
  // Side by side, each pane is a labelled region; as tabs, a tab panel.
  const paneRole = (name: 'trip' | 'next', label: string) =>
    split
      ? { 'aria-label': label }
      : { role: 'tabpanel', 'aria-labelledby': `tab-${name}`, hidden: tab !== name };

  return (
    <>
      <div className="app" inert={startDialog || askClear}>
        <aside className={needsStart ? 'sidebar waiting' : 'sidebar'} inert={needsStart}>
          <div className="sidebar-head">
            <header className="panel-header">
              <h1>Incremental Router</h1>
              <button type="button" className="link" onClick={() => fileInput.current?.click()}>
                Open plan…
              </button>
            </header>
            {alert && (
              <p
                className={alert.tone === 'error' ? 'error' : 'warning'}
                role={alert.tone === 'error' ? 'alert' : 'status'}
              >
                {alert.text}
              </p>
            )}
          </div>

          {!split && (
            <div className="pane-tabs" role="tablist" aria-label="Trip or next leg">
              <button
                type="button"
                role="tab"
                id="tab-trip"
                aria-selected={tab === 'trip'}
                aria-controls="pane-trip"
                onClick={() => setTab('trip')}
              >
                {committed ? `Trip (${legCount(committed.legs.length)})` : 'Trip'}
              </button>
              <button
                type="button"
                role="tab"
                id="tab-next"
                aria-selected={tab === 'next'}
                aria-controls="pane-next"
                onClick={() => setTab('next')}
              >
                Next leg
              </button>
            </div>
          )}

          <div className="panes">
            <section
              className="panel"
              id="pane-trip"
              {...paneRole('trip', 'Trip')}
              onKeyDown={(e) => e.key === 'Tab' && keepFocusInView(e.currentTarget)}
            >
              {committed ? (
                <>
                  {startSection}
                  <Itinerary
                    plan={committed}
                    issues={issues}
                    direction={direction}
                    onSetDuration={(legId, s) =>
                      applyEdit(setLegDuration(committed, legId, s), 'time change', legId)
                    }
                    onSetStart={(legId, time) =>
                      applyEdit(setLegStart(committed, legId, time), 'time change', legId)
                    }
                    onSetEnd={(legId, time) =>
                      applyEdit(setLegEnd(committed, legId, time), 'time change', legId)
                    }
                    onSwitchMode={switchMode}
                    onMerge={(legId, nextId) =>
                      applyEdit(mergeWithNext(committed, legId, nextId), 'merge', legId)
                    }
                    onRename={rename}
                    onRemove={(legId) => {
                      clearMessages();
                      commit(removeFrom(committed, legId, direction), 'remove');
                    }}
                    onSummary={openSummary}
                    message={legMessage}
                    reveal={added && { id: added.id, legIds: added.legIds }}
                    visible={split || tab === 'trip'}
                    disabled={busy}
                  />
                </>
              ) : (
                <section>
                  <h2>Itinerary</h2>
                  <p className="hint">The legs you add appear here, in order, with their times.</p>
                </section>
              )}
              <footer className="muted">
                Transit data: 511.org
                {updated && (
                  <>
                    ,{' '}
                    <time dateTime={updated} title={updatedTitle ?? undefined}>
                      updated {formatShortDate(updated)}
                    </time>
                  </>
                )}{' '}
                · Routing: {health?.routing_provider ?? '…'} · Map © OpenStreetMap contributors,
                OpenFreeMap
              </footer>
            </section>

            <section
              className="panel"
              id="pane-next"
              ref={panel}
              {...paneRole('next', 'Next leg')}
              onKeyDown={(e) => e.key === 'Tab' && keepFocusInView(e.currentTarget)}
            >
              <TimetableStatus />
              {uncovered.length > 0 && (
                <p className="warning">
                  Schedule data doesn't cover {day} for: {uncovered.join(', ')}. The timetable
                  is updated from 511.org every week.
                </p>
              )}
              {!committed && startSection}
              {plan && frontier && scope && (
                <NextLeg
                  direction={direction}
                  mode={mode}
                  frontier={frontier}
                  busy={busy}
                  onDirection={(d) => {
                    if (d === direction) return; // The end you're at already.
                    setDirection(d);
                    clearMessages();
                    resetBuilder();
                  }}
                  onMode={chooseMode}
                  added={added}
                  error={error}
                  notice={notice}
                  laterNotice={pickedRoute?.fallback ?? null}
                  radiusM={radiusM}
                  onRadius={setRadiusM}
                  access={access}
                  onAccess={setAccess}
                  lines={calls && lines}
                  shownLines={shownLines}
                  scope={scope}
                  cut={transit.cut}
                  lineFilter={lineFilter}
                  onLineFilter={setLineFilter}
                  onLongWindow={setLongWindow}
                  searching={transit.searching}
                  searchError={transit.error}
                  onRetrySearch={transit.retry}
                  noteFor={(call) => transferNote(call, ride, direction)}
                  selection={selection}
                  missed={missed}
                  onChooseCall={chooseCall}
                  onChooseLine={chooseLine}
                  onHoverLine={setListHover}
                  onDwellLine={setListDwell}
                  highlightLines={mapHover}
                  onChooseStop={chooseStop}
                  onBackToCalls={backToList}
                  pending={pending}
                  onPendingName={(name) =>
                    setPending((p) => (p ? { ...p, place: withName(p.place, name) } : p))
                  }
                  onAddPending={addPending}
                  onCancelPending={cancelPending}
                  waitMinutes={waitMinutes}
                  onWaitMinutes={setWaitMinutes}
                  onAddWait={addWait}
                />
              )}
            </section>
          </div>

          {(committed || history.length > 0) && (
            <UndoBar
              history={history}
              onUndo={undo}
              canClear={!!committed}
              onClear={() => setAskClear(true)}
              disabled={busy}
            />
          )}
        </aside>
        <MapView
          ref={mapRef}
          start={committed ? planStart(committed).place : anchorPlace}
          end={committed ? planEnd(committed).place : null}
          lines={showSummary ? NO_PREVIEWS : previews}
          focusLine={shown(listHover)}
          frameLine={shown(listDwell)}
          tripPreview={tripPreview}
          pendingPoint={pending?.place ?? null}
          pendingRoute={pending?.route.geometry ?? null}
          picking={onEmptyClick !== 'menu'}
          startDraggable={!committed && !busy}
          onMoveStart={moveAnchor}
          legs={committed?.legs ?? NO_LEGS}
          onPick={pickOnMap}
          network={network}
          showNetwork={choosingStart}
          onChooseStation={startAtStation}
          onHoverLines={setMapHover}
          onChooseLine={chooseLine}
          onChooseStop={(sequence) => !busy && void chooseStop(sequence)}
          menu={mapMenu}
          onMenu={(id, point) => {
            if (id === 'move') moveAnchor(point);
            else if (!busy && (id === 'walk' || id === 'bike')) void addPathAt(id, point);
          }}
        />
        {needsStart && pickingStart && (
          <div className="map-banner" role="status">
            Select start location on map.{' '}
            <button type="button" className="link" onClick={() => setPickingStart(false)}>
              Back
            </button>
          </div>
        )}
      </div>
      {/* Outside the app, so the start dialog can open a plan while the sidebar waits. */}
      <input
        ref={fileInput}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={openPlanFile}
      />
      {startDialog && (
        <StartPrompt
          timeInput={timeInput}
          onTime={(value) => {
            setTimeInput(value);
            clearMessages();
          }}
          onChooseOnMap={() => setPickingStart(true)}
          onUseLocation={canLocate() ? () => void startHere() : undefined}
          locating={locating}
          onNow={() => {
            setTimeInput(nowLocalInput());
            clearMessages();
          }}
          onOpenPlan={() => fileInput.current?.click()}
          undoText={history.length ? undoText(history) : null}
          onUndo={() => undo()}
          message={alert?.tone === 'error' ? alert.text : null}
        />
      )}
      {askClear && committed && (
        <ClearDialog
          onClear={clear}
          onCancel={() => setAskClear(false)}
        />
      )}
      {showSummary && committed && (
        <PlanSummary
          plan={committed}
          issues={issues}
          mapImage={mapImage}
          onClose={closeSummary}
        />
      )}
      {committed && (
        <div className="print-only">
          <h1>Trip plan</h1>
          {mapImage && <img className="plan-map" src={mapImage} alt="Map of the whole trip" />}
          <PlanTable plan={committed} issues={issues} />
        </div>
      )}
    </>
  );
}
