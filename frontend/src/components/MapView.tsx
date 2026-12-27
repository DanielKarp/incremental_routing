import type { Feature, FeatureCollection, LineString, Point } from 'geojson';
import * as maplibregl from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import {
  type Ref,
  type RefObject,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { LatLon, Network, NetworkLine, Station, StationTier } from '../api';
import { fade, isPale } from '../color';
import {
  type LinePreview,
  accessText,
  choicesText,
  inListOrder,
  previewText,
} from '../linePreviews';
import {
  DOUBLE_TAP_MS,
  type MapMenuItem,
  PinDrop,
  SingleClick,
  clickWaitMs,
  isRepeatClick,
} from '../mapClicks';
import type { Leg, Place } from '../plan/types';
import { formatTime } from '../time';

// MapLibre finds its worker next to its own module by default, which breaks once Vite
// pre-bundles (dev) or bundles (build) it: the map would show only its background colour.
maplibregl.setWorkerUrl(workerUrl);

// OpenFreeMap: free vector tiles from OpenStreetMap data, no API key.
const MAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const BAY_AREA: [number, number] = [-122.05, 37.5];
const ACCENT = '#2563eb';
// How far in showPoint goes, at least: streets and stops, with the stations' buttons.
const POINT_ZOOM = 15;
const PENDING = '#7c3aed';
const START = '#d1495b';
const END = '#15803d';
// Edges that are white for most routes are this instead for pale ones (see isPale).
const PALE_EDGE = '#4b5563';
const SNAPSHOT_TIMEOUT_MS = 10_000;
// How far a menu sits from the point it was opened at, and a label from the pointer (pixels).
const MENU_OFFSET_PX = 10;
const TIP_OFFSET_PX = 10;
// How wide a label or menu can be, and how close it can come to the map's sides (pixels).
const POPUP_MAX_PX = 360;
const EDGE_PX = 8;
// How far from the pointer (pixels) a line or stop still counts as under it.
const POINTER_SLOP_PX = 6;
// At most this many line names in the hover label.
const MAX_LABELS = 4;
// While you choose where to start, the map shows the stations from these zooms on: rail and
// ferries from the whole Bay, light rail at city zoom, buses at street zoom. The lines between
// them are drawn this much of the way from their colour to white. Rail and ferry stations are
// drawn a little larger than the rest (pixels).
const STATION_LAYERS: { id: string; tiers: StationTier[]; minzoom: number; larger: number }[] = [
  { id: 'stations-bus', tiers: ['bus'], minzoom: 15, larger: 0 },
  { id: 'stations-tram', tiers: ['tram'], minzoom: 13, larger: 0 },
  { id: 'stations-major', tiers: ['rail', 'ferry'], minzoom: 0, larger: 1.5 },
];
const STATION_LAYER_IDS = STATION_LAYERS.map((l) => l.id);
const NETWORK_FADE = 0.55;

export interface PreviewStop {
  lat: number;
  lon: number;
  name: string;
  /** For the trip being chosen: the stop's place on it, its time, and whether you can pick it. */
  sequence?: number;
  time?: string;
  choosable?: boolean;
}

/** The trip being chosen: its stops, and the line to draw (following its shape if known). */
export interface TripPreview {
  stops: PreviewStop[];
  line: [number, number][];
  /** The route's colour, hex without '#'. */
  color?: string | null;
}

/** A view of the map to come back to (see MapHandle.saveView). */
export interface SavedView {
  camera: maplibregl.CameraOptions;
  /** How many times you had moved the map yourself when it was saved. */
  moves: number;
}

export interface MapHandle {
  /** A PNG data URL of the map fitted to the whole plan, or null if it can't be captured. */
  snapshot(): Promise<string | null>;
  /**
   * The view to come back to from the stop chooser: the map as it is now, or as it was before
   * the line you rested on in the list was framed, since the trip's framing is much the same.
   */
  saveView(): SavedView | null;
  /** Eases back to a saved view, unless you've moved the map yourself since it was saved. */
  restoreView(view: SavedView): void;
  /** Eases to a point, such as your location, close enough in to see the streets around it. */
  showPoint(point: { lat: number; lon: number }): void;
}

interface Props {
  ref?: Ref<MapHandle>;
  /** Where the plan begins (before any legs: the point it is planned from). */
  start: Place | null;
  /** Where the plan ends, once it has legs. */
  end: Place | null;
  /** While choosing a trip: every line in the list, drawn faintly with the stop to catch it. */
  lines: LinePreview[];
  /** The line pointed at in the list: highlighted. */
  focusLine: string | null;
  /** The line the pointer rested on in the list (see CallList): framed. */
  frameLine: string | null;
  tripPreview: TripPreview | null;
  /** A walk or bike leg being set up: its picked point and route. */
  pendingPoint: Place | null;
  pendingRoute: [number, number][] | null;
  /** Whether a click on empty map picks a point (shows a crosshair), rather than open the menu. */
  picking: boolean;
  /** The stations and the rail and ferry lines, once they've been found. */
  network: Network | null;
  /** Whether to show them, and let you start at a station: while you choose where to start. */
  showNetwork: boolean;
  onChooseStation: (station: Station) => void;
  /** Whether the start pin can be dragged (before the first leg). */
  startDraggable: boolean;
  /** The start pin was dropped there. False if the start can't move now: the pin goes back. */
  onMoveStart: (point: LatLon) => boolean;
  legs: Leg[];
  onPick: (point: LatLon) => void;
  /** The lines under the pointer on the map, if any. */
  onHoverLines: (keys: string[]) => void;
  onChooseLine: (key: string) => void;
  /** A stop of the trip being chosen was clicked. */
  onChooseStop: (sequence: number) => void;
  /**
   * What a right-click offers at the point clicked, as does a click on empty map that picks
   * nothing; none means no menu.
   */
  menu: MapMenuItem[];
  onMenu: (id: string, point: LatLon) => void;
}

/** A menu open on the map, and whether it still offers what it did when it opened. */
interface OpenMenu {
  popup: maplibregl.Popup;
  outdated: (now: Props) => boolean;
}

/**
 * What's under the pointer: a station to start from, a stop of the trip being chosen, or some
 * line previews.
 */
type Hit =
  | { kind: 'station'; id: string }
  | { kind: 'stop'; stop: maplibregl.MapGeoJSONFeature }
  | { kind: 'lines'; keys: string[] };

export function MapView(props: Props) {
  const { ref, start, end, lines, focusLine, frameLine, tripPreview } = props;
  const { pendingPoint, pendingRoute } = props;
  const { picking, legs, network, showNetwork } = props;
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  // Map event handlers are bound once; these keep them looking at the latest props.
  const latest = useRef(props);
  // Sources and layers can only be added once the style has loaded.
  const [styleReady, setStyleReady] = useState(false);
  // The lines under the pointer on the map: highlighted, but not framed (the map stays put).
  const [mapHover, setMapHover] = useState<string[]>([]);
  // The view before a line in the list was framed, to go back to when the pointer leaves, and
  // the plan's legs and your moves then.
  const viewBeforeFocus = useRef<{
    view: maplibregl.CameraOptions;
    legs: Leg[];
    moves: number;
  } | null>(null);
  // How many times you've moved the map yourself: dragged, zoomed or turned it. The app's own
  // moves don't count.
  const userMoves = useRef(0);
  // The menu open on the map, if any: which line (where several meet), or the map's menu.
  const menu = useRef<OpenMenu | null>(null);

  useEffect(() => {
    latest.current = props;
  });
  // The stations by ID, for the handlers to label and choose them.
  const stationsById = useMemo(
    () => new Map((network?.stations ?? []).map((s) => [s.id, s])),
    [network],
  );
  const stations = useRef(stationsById);
  useEffect(() => {
    stations.current = stationsById;
  });

  useEffect(() => {
    const m = new maplibregl.Map({
      container: container.current!,
      style: MAP_STYLE,
      center: BAY_AREA,
      zoom: 9.5,
      // Keeps the last frame readable, so the plan can be captured for printing.
      canvasContextAttributes: { preserveDrawingBuffer: true },
    });
    m.addControl(new maplibregl.NavigationControl(), 'top-right');
    const tip = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      className: 'map-tip',
      offset: TIP_OFFSET_PX,
      maxWidth: 'none', // Set to fit the map (see keepInMap).
    });
    // The station under the pointer, drawn larger.
    let pointed: string | null = null;
    const pointAt = (id: string | null) => {
      if (id === pointed) return;
      if (pointed !== null) m.setFeatureState({ source: 'stations', id: pointed }, { on: false });
      if (id !== null) m.setFeatureState({ source: 'stations', id }, { on: true });
      pointed = id;
    };
    let hovered: string[] = [];
    const hover = (keys: string[]) => {
      if (keys.join('\n') === hovered.join('\n')) return;
      hovered = keys;
      setMapHover(keys);
      latest.current.onHoverLines(keys);
    };
    const isOpen = () => !!menu.current?.popup.isOpen();
    const closeMenu = () => menu.current?.popup.remove();
    const choose = (key: string) => {
      hover([]);
      latest.current.onChooseLine(key);
    };
    // Escape closes an open menu and does nothing else: the key is marked as used, so the
    // summary and the panel leave it alone (see App). It's heard first, before the page's own
    // fields, so it doesn't clear Filter lines as well when that has focus (see NextLeg).
    const closeOnEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !isOpen()) return;
      closeMenu();
      e.preventDefault();
    };
    document.addEventListener('keydown', closeOnEscape, true);
    /** Opens the map's menu at a point, if it offers anything. */
    const openMenu = (at: maplibregl.LngLat): boolean => {
      const items = latest.current.menu;
      if (!items.length) return false;
      tip.remove();
      hover([]);
      closeMenu();
      const point = { lat: at.lat, lon: at.lng };
      const offered = JSON.stringify(items);
      menu.current = {
        popup: showMenu(
          m,
          at,
          items.map((item) => ({
            content: [item.label],
            onChoose: () => latest.current.onMenu(item.id, point),
          })),
        ),
        outdated: (now) => JSON.stringify(now.menu) !== offered,
      };
      return true;
    };
    // A click on empty map waits to see whether it's half of a double-click (or a double tap),
    // which only zooms.
    const singleClick = new SingleClick();
    // When a finger last left the map: a click that soon after is a tap. And whether a finger is
    // on the map, and whether one held down there opened the menu.
    let liftedAt = -Infinity;
    let touching = false;
    let heldOpen = false;

    m.on('mousemove', (e) => {
      const hit = hitAt(m, e.point);
      m.getCanvas().style.cursor = hit ? 'pointer' : latest.current.picking ? 'crosshair' : '';
      pointAt(hit?.kind === 'station' ? hit.id : null);
      if (!hit) {
        tip.remove();
        hover([]);
        return;
      }
      const { lines, start } = latest.current;
      const label = hitLabel(hit, lines, stations.current, !!start);
      tip.setLngLat(e.lngLat).setDOMContent(label).addTo(m);
      keepInMap(m, tip, TIP_OFFSET_PX);
      hover(hit.kind === 'lines' ? hit.keys : []);
    });
    m.on('mouseout', () => {
      tip.remove();
      hover([]);
      pointAt(null);
    });
    // Only your moves come from an input event.
    m.on('movestart', (e) => {
      if (e.originalEvent) userMoves.current++;
    });
    m.on('click', (e) => {
      singleClick.cancel(); // The newest click counts.
      const tapped = performance.now() - liftedAt < DOUBLE_TAP_MS;
      // Lifting the finger held down to open the menu can click as well: that isn't a click away
      // from the menu.
      const lift = heldOpen && tapped;
      heldOpen = false;
      if (lift) return;
      // A click away from an open menu only closes it: it mustn't move the plan's start.
      if (isOpen()) {
        closeMenu();
        return;
      }
      // The second click of a double-click only zooms.
      if (isRepeatClick(e.originalEvent)) return;
      const hit = hitAt(m, e.point);
      const { lines, onChooseStop } = latest.current;
      if (!hit) {
        const at = e.lngLat;
        singleClick.wait(() => {
          const { picking, onPick } = latest.current;
          if (picking) onPick({ lat: at.lat, lon: at.lng });
          else openMenu(at);
        }, clickWaitMs(tapped));
        return;
      }
      tip.remove(); // What it labelled is about to change.
      if (hit.kind === 'station') {
        const station = stations.current.get(hit.id);
        pointAt(null);
        if (station) latest.current.onChooseStation(station);
      } else if (hit.kind === 'stop') {
        const { sequence, choosable } = hit.stop.properties;
        if (choosable) onChooseStop(Number(sequence));
      } else if (hit.keys.length === 1) {
        choose(hit.keys[0]);
      } else {
        const offered = choicesText(hit.keys, lines);
        menu.current = {
          popup: showLineChooser(m, e.lngLat, hit.keys, lines, { choose, hover }),
          outdated: (now) => choicesText(hit.keys, now.lines) !== offered,
        };
      }
    });
    m.on('dblclick', () => singleClick.cancel());
    // A touch soon after a tap is a double tap, which zooms (touch screens send no dblclick
    // for it), or the start of some other gesture.
    m.on('touchstart', () => {
      singleClick.cancel();
      touching = true;
      heldOpen = false;
    });
    m.on('touchend', () => {
      touching = false;
      liftedAt = performance.now();
    });
    m.on('touchcancel', () => {
      touching = false;
    });
    // A right-click, or a finger held still on the map (MapLibre's long press).
    m.on('contextmenu', (e) => {
      singleClick.cancel();
      if (!openMenu(e.lngLat)) return;
      heldOpen = touching;
      e.originalEvent.preventDefault(); // No browser menu on top of ours.
    });
    m.on('load', () => {
      addOverlayLayers(m);
      setStyleReady(true);
    });
    map.current = m;
    // Lets browser tests (and the console) reach the map in development builds.
    if (import.meta.env.DEV) Object.assign(window, { __map: m });
    return () => {
      document.removeEventListener('keydown', closeOnEscape, true);
      singleClick.cancel();
      m.remove();
      map.current = null;
      setStyleReady(false);
    };
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      async snapshot() {
        const m = map.current;
        const bounds = planBounds(legs);
        if (!m || !bounds) return null;
        m.fitBounds(bounds, { padding: 40, maxZoom: 15, animate: false });
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, SNAPSHOT_TIMEOUT_MS);
          m.once('idle', () => {
            clearTimeout(timer);
            resolve();
          });
          m.triggerRepaint();
        });
        try {
          return m.getCanvas().toDataURL('image/png');
        } catch {
          return null; // A tainted canvas (cross-origin tiles without CORS) can't be read.
        }
      },
      saveView() {
        const m = map.current;
        if (!m) return null;
        const framed = viewBeforeFocus.current;
        const moves = userMoves.current;
        return { camera: framed && framed.moves === moves ? framed.view : cameraOf(m), moves };
      },
      restoreView({ camera, moves }) {
        const m = map.current;
        if (m && moves === userMoves.current) m.easeTo({ ...camera, duration: 500 });
      },
      showPoint({ lat, lon }) {
        const m = map.current;
        if (!m) return;
        m.easeTo({ center: [lon, lat], zoom: Math.max(m.getZoom(), POINT_ZOOM), duration: 800 });
      },
    }),
    [legs],
  );

  useMarker(map, start, START, {
    enabled: props.startDraggable,
    title: 'Drag to move the start',
    onDrop: (point) => latest.current.onMoveStart(point),
  });
  useMarker(map, end, END);
  useMarker(map, pendingPoint, PENDING);

  useEffect(() => {
    if (map.current) map.current.getCanvas().style.cursor = picking ? 'crosshair' : '';
  }, [picking]);

  // An open menu closes once it no longer offers what it did: the map's menu when the plan or
  // the direction has changed it (or the summary covers the map), and Which line? when its lines
  // are found again or filtered out. Choosing from it then could do something it doesn't say.
  const menuItems = JSON.stringify(props.menu);
  useEffect(() => {
    const open = menu.current;
    if (open?.popup.isOpen() && open.outdated(latest.current)) open.popup.remove();
  }, [lines, menuItems]);

  useEffect(() => {
    const source = map.current?.getSource<maplibregl.GeoJSONSource>('pending');
    if (!styleReady || !source) return;
    const route = pendingRoute && pendingRoute.length > 1 ? [pendingRoute] : [];
    source.setData(lineCollection(route));
  }, [styleReady, pendingRoute]);

  useEffect(() => {
    const source = map.current?.getSource<maplibregl.GeoJSONSource>('legs');
    if (styleReady && source) source.setData(legFeatures(legs));
  }, [styleReady, legs]);

  useEffect(() => {
    const m = map.current;
    if (!m || !styleReady || !network) return;
    m.getSource<maplibregl.GeoJSONSource>('network')?.setData(networkFeatures(network.lines));
    m.getSource<maplibregl.GeoJSONSource>('stations')?.setData(stationFeatures(network.stations));
  }, [styleReady, network]);

  useEffect(() => {
    const m = map.current;
    if (!m || !styleReady) return;
    const visibility = showNetwork ? 'visible' : 'none';
    for (const id of ['network-lines', ...STATION_LAYER_IDS]) {
      m.setLayoutProperty(id, 'visibility', visibility);
    }
  }, [styleReady, showNetwork]);

  // Show the whole plan whenever it changes.
  useEffect(() => {
    const bounds = planBounds(legs);
    if (map.current && bounds) map.current.fitBounds(bounds, { padding: 60, maxZoom: 15 });
  }, [legs]);

  useEffect(() => {
    const m = map.current;
    const source = m?.getSource<maplibregl.GeoJSONSource>('trip-preview');
    if (!m || !styleReady || !source) return;
    source.setData(previewFeatures(tripPreview));
    if (tripPreview && tripPreview.line.length > 1) {
      const bounds = new maplibregl.LngLatBounds();
      tripPreview.line.forEach((c) => bounds.extend(c));
      m.fitBounds(bounds, { padding: 60, maxZoom: 14 });
    }
  }, [styleReady, tripPreview]);

  useEffect(() => {
    const source = map.current?.getSource<maplibregl.GeoJSONSource>('line-previews');
    if (styleReady && source) source.setData(lineFeatures(lines));
  }, [styleReady, lines]);

  // Frame the line the pointer rested on in the list, and go back to the earlier view when
  // the pointer leaves the list. Lines merely passed over, or scrolled past, are highlighted
  // but not framed. The map doesn't move when a list loads: that happens after every change.
  // A line's path can arrive after the pointer has rested on its row; it's framed then.
  const framable = !!frameLine && lines.some((l) => l.key === frameLine && l.line);
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const { lines: all, legs: now, tripPreview: trip } = latest.current;
    const bounds = frameLine && linesBounds(all.filter((l) => l.key === frameLine));
    if (bounds) {
      viewBeforeFocus.current ??= { view: cameraOf(m), legs: now, moves: userMoves.current };
      m.fitBounds(bounds, { padding: 60, maxZoom: 15, duration: 500 });
    } else if (!frameLine && viewBeforeFocus.current) {
      // Not when a trip was just chosen, or the plan changed: the map shows those instead.
      if (!trip && viewBeforeFocus.current.legs === now) {
        m.easeTo({ ...viewBeforeFocus.current.view, duration: 500 });
      }
      viewBeforeFocus.current = null;
    }
  }, [frameLine, framable]);

  // As a string, so the effect runs only when the lines change. Lines pointed at on the map
  // may have been filtered out of the list since.
  const pointed = mapHover.filter((key) => lines.some((l) => l.key === key));
  const highlight = JSON.stringify(pointed.length ? pointed : focusLine ? [focusLine] : []);
  useEffect(() => {
    if (styleReady && map.current) highlightLines(map.current, JSON.parse(highlight));
  }, [styleReady, highlight]);

  return <div ref={container} className="map" data-testid="map" />;
}

/** Where the map is looking now. */
function cameraOf(m: maplibregl.Map): maplibregl.CameraOptions {
  return { center: m.getCenter(), zoom: m.getZoom(), bearing: m.getBearing(), pitch: m.getPitch() };
}

/** A pin you can drag while `drag.enabled`: where it's dropped goes to `drag.onDrop`. */
interface PinDrag {
  enabled: boolean;
  /** Shown on the pin while it can be dragged. */
  title: string;
  /** False if the place can't move now: the pin goes back. */
  onDrop: (point: LatLon) => boolean;
}

function useMarker(
  map: RefObject<maplibregl.Map | null>,
  place: Place | null,
  color: string,
  drag?: PinDrag,
) {
  const at: [number, number] | null = place ? [place.lon, place.lat] : null;
  const shown = at !== null;
  // The pin moves with the place rather than being made again, so it keeps keyboard focus
  // while it's dragged with the arrow keys.
  const position = useRef(at);
  const marker = useRef<maplibregl.Marker | null>(null);
  const onDrop = useRef(drag?.onDrop);
  // A drag with the mouse or a finger ends with the drop, and so does each press of an arrow
  // key: a pin moved with the keys is dropped once they pause.
  const [drop] = useState(() => new PinDrop());
  useEffect(() => {
    position.current = at;
    onDrop.current = drag?.onDrop;
  });
  useEffect(() => {
    if (!map.current || !position.current) return;
    const pin = new maplibregl.Marker({ color }).setLngLat(position.current).addTo(map.current);
    const element = pin.getElement();
    let byKeys = false;
    element.addEventListener('keydown', (e) => {
      if (e.key.startsWith('Arrow') && !e.altKey && !e.ctrlKey && !e.metaKey) byKeys = true;
    });
    element.addEventListener('blur', () => drop.now());
    pin.on('dragend', () => {
      drop.dragEnd(byKeys, () => {
        const { lat, lng } = pin.getLngLat().wrap();
        if (!onDrop.current?.({ lat, lon: lng }) && position.current) {
          pin.setLngLat(position.current);
        }
      });
      byKeys = false;
    });
    marker.current = pin;
    return () => {
      drop.cancel();
      pin.remove();
      marker.current = null;
    };
  }, [map, shown, color, drop]);
  const lat = place?.lat;
  const lon = place?.lon;
  useEffect(() => {
    // Moved some other way (by Undo, say) while it waited to be dropped: that move counts.
    drop.cancel();
    if (lat !== undefined && lon !== undefined) marker.current?.setLngLat([lon, lat]);
  }, [lat, lon, drop]);
  const title = drag?.enabled ? drag.title : null;
  useEffect(() => {
    const pin = marker.current;
    if (!pin) return;
    pin.setDraggable(title !== null);
    if (title !== null) pin.getElement().title = title;
    else pin.getElement().removeAttribute('title');
  }, [title, shown]);
}

const EMPTY: FeatureCollection = { type: 'FeatureCollection', features: [] };
const isLine: maplibregl.ExpressionSpecification = ['==', ['geometry-type'], 'LineString'];
const isPoint: maplibregl.ExpressionSpecification = ['==', ['geometry-type'], 'Point'];
const routeColor: maplibregl.ExpressionSpecification = ['coalesce', ['get', 'color'], ACCENT];
const hasEdge: maplibregl.ExpressionSpecification = ['to-boolean', ['get', 'edge']];
// White, or dark for a pale route; the route's colour, or dark for a pale one.
const whiteEdge: maplibregl.ExpressionSpecification = ['coalesce', ['get', 'edge'], '#ffffff'];
const routeEdge: maplibregl.ExpressionSpecification = ['coalesce', ['get', 'edge'], routeColor];
const isChoosable: maplibregl.ExpressionSpecification = ['==', ['get', 'choosable'], true];
const noLines: maplibregl.ExpressionSpecification = ['literal', []];
const round: maplibregl.LineLayerSpecification['layout'] = {
  'line-cap': 'round',
  'line-join': 'round',
};

function addOverlayLayers(m: maplibregl.Map) {
  m.addSource('network', { type: 'geojson', data: EMPTY });
  m.addSource('stations', { type: 'geojson', data: EMPTY, promoteId: 'id' });
  m.addSource('line-previews', { type: 'geojson', data: EMPTY });
  m.addSource('trip-preview', { type: 'geojson', data: EMPTY });
  m.addSource('legs', { type: 'geojson', data: EMPTY });
  m.addSource('pending', { type: 'geojson', data: EMPTY });

  // While you choose where to start: the rail and ferry lines, faint, and the stations on them
  // (see STATION_LAYERS), drawn as the stops of a trip you can choose are. Under everything else.
  m.addLayer({
    id: 'network-lines',
    type: 'line',
    source: 'network',
    layout: { ...round, visibility: 'none' },
    paint: {
      'line-color': ['get', 'color'],
      'line-width': ['interpolate', ['linear'], ['zoom'], 9, 1.5, 14, 3],
    },
  });
  // Larger under the pointer (MapLibre only takes zoom as the outermost input).
  const pointedAt: maplibregl.ExpressionSpecification = [
    'boolean',
    ['feature-state', 'on'],
    false,
  ];
  for (const { id, tiers, minzoom, larger } of STATION_LAYERS) {
    const radius = (r: number): maplibregl.ExpressionSpecification => [
      'case',
      pointedAt,
      r + larger + 2,
      r + larger,
    ];
    m.addLayer({
      id,
      type: 'circle',
      source: 'stations',
      minzoom,
      filter: ['in', ['get', 'tier'], ['literal', tiers]],
      layout: { visibility: 'none' },
      paint: {
        'circle-radius': [
          'interpolate',
          ['linear'],
          ['zoom'],
          9,
          radius(3.5),
          12,
          radius(5),
          15,
          radius(6),
        ],
        'circle-color': '#ffffff',
        'circle-stroke-color': routeEdge,
        'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 9, 1.5, 12, 2],
      },
    });
  }

  // The lines you could take: thin and see-through under everything else. The ones pointed at
  // get a white halo, where a planned ride has a dark edge (a pale line gets a thin dark one).
  m.addLayer({
    id: 'line-previews-halo',
    type: 'line',
    source: 'line-previews',
    filter: ['all', isLine, ['in', ['get', 'key'], noLines]],
    layout: round,
    paint: {
      'line-color': whiteEdge,
      'line-width': ['case', hasEdge, 6, 8],
      'line-opacity': 0.9,
    },
  });
  m.addLayer({
    id: 'line-previews',
    type: 'line',
    source: 'line-previews',
    filter: isLine,
    layout: round,
    paint: { 'line-color': routeColor, 'line-width': 3, 'line-opacity': 0.6 },
  });
  // Wider than the drawn line and invisible, so a line is easy to point at.
  m.addLayer({
    id: 'line-previews-hit',
    type: 'line',
    source: 'line-previews',
    filter: isLine,
    paint: { 'line-color': '#000000', 'line-width': 14, 'line-opacity': 0 },
  });
  m.addLayer({
    id: 'line-preview-stops',
    type: 'circle',
    source: 'line-previews',
    filter: isPoint,
    paint: {
      'circle-radius': 4,
      'circle-color': routeColor,
      'circle-stroke-color': whiteEdge,
      'circle-stroke-width': 2,
    },
  });

  // The trip being chosen, in its route's colour, with the stops you can pick.
  m.addLayer({
    id: 'trip-preview-halo',
    type: 'line',
    source: 'trip-preview',
    filter: isLine,
    layout: round,
    paint: {
      'line-color': whiteEdge,
      'line-width': ['case', hasEdge, 6, 8],
      'line-opacity': 0.9,
    },
  });
  m.addLayer({
    id: 'trip-preview-line',
    type: 'line',
    source: 'trip-preview',
    filter: isLine,
    layout: round,
    paint: { 'line-color': routeColor, 'line-width': 4, 'line-opacity': 0.9 },
  });
  m.addLayer({
    id: 'trip-preview-stops',
    type: 'circle',
    source: 'trip-preview',
    filter: isPoint,
    paint: {
      'circle-radius': ['case', isChoosable, 6, 3.5],
      'circle-color': '#ffffff',
      'circle-stroke-color': ['case', isChoosable, routeEdge, '#9ca3af'],
      'circle-stroke-width': 2,
    },
  });

  // A dark edge under each ride, so pale route colours (Caltrain's grey locals, BART's yellow)
  // still stand out from the map.
  m.addLayer({
    id: 'legs-transit-casing',
    type: 'line',
    source: 'legs',
    filter: ['all', isLine, ['==', ['get', 'mode'], 'transit']],
    layout: round,
    paint: { 'line-color': '#1f2937', 'line-width': 8, 'line-opacity': 0.8 },
  });
  m.addLayer({
    id: 'legs-transit',
    type: 'line',
    source: 'legs',
    filter: ['all', isLine, ['==', ['get', 'mode'], 'transit']],
    layout: round,
    paint: { 'line-color': routeColor, 'line-width': 5 },
  });
  m.addLayer({
    id: 'legs-path',
    type: 'line',
    source: 'legs',
    filter: ['all', isLine, ['!=', ['get', 'mode'], 'transit']],
    layout: round,
    paint: {
      'line-color': ['match', ['get', 'mode'], 'bike', '#15803d', '#374151'],
      'line-width': 3,
      'line-dasharray': [1, 2],
    },
  });
  // The plan's start and end, drawn into the map (unlike the markers) so snapshots show them.
  m.addLayer({
    id: 'legs-ends',
    type: 'circle',
    source: 'legs',
    filter: isPoint,
    paint: {
      'circle-radius': 7,
      'circle-color': ['match', ['get', 'end'], 'start', START, END],
      'circle-stroke-color': '#ffffff',
      'circle-stroke-width': 2,
    },
  });
  m.addLayer({
    id: 'pending-path',
    type: 'line',
    source: 'pending',
    layout: round,
    paint: { 'line-color': PENDING, 'line-width': 4, 'line-dasharray': [1, 1.5] },
  });
}

type NumberValue = maplibregl.DataDrivenPropertyValueSpecification<number>;

/** Brings some line previews forward (or none, for all at their usual strength). */
function highlightLines(m: maplibregl.Map, keys: string[]) {
  const isKey: maplibregl.ExpressionSpecification = ['in', ['get', 'key'], ['literal', keys]];
  // The value for the highlighted lines, for the rest, and for all when none is highlighted.
  const pick = (on: number, off: number, none: number) =>
    (keys.length ? ['case', isKey, on, off] : none) as NumberValue;
  m.setFilter('line-previews-halo', ['all', isLine, isKey]);
  m.setPaintProperty('line-previews', 'line-opacity', pick(1, 0.2, 0.6));
  m.setPaintProperty('line-previews', 'line-width', pick(4, 3, 3));
  m.setLayoutProperty('line-previews', 'line-sort-key', pick(1, 0, 0));
  m.setPaintProperty('line-preview-stops', 'circle-radius', pick(6, 4, 4));
  m.setPaintProperty('line-preview-stops', 'circle-opacity', pick(1, 0.25, 1));
  m.setPaintProperty('line-preview-stops', 'circle-stroke-opacity', pick(1, 0.25, 1));
}

function hitAt(m: maplibregl.Map, point: maplibregl.Point): Hit | null {
  const box: [maplibregl.PointLike, maplibregl.PointLike] = [
    [point.x - POINTER_SLOP_PX, point.y - POINTER_SLOP_PX],
    [point.x + POINTER_SLOP_PX, point.y + POINTER_SLOP_PX],
  ];
  // While you choose where to start, a station comes first: the one drawn on top under the
  // pointer (a rail station over a tram stop), or else the nearest just beside it.
  const shownStations = STATION_LAYER_IDS.filter(
    (id) => m.getLayer(id) && m.getLayoutProperty(id, 'visibility') === 'visible',
  );
  if (shownStations.length) {
    const [onTop] = m.queryRenderedFeatures(point, { layers: shownStations });
    const beside = () => m.queryRenderedFeatures(box, { layers: shownStations });
    const station = onTop ?? closestTo(m, point, beside());
    if (station) return { kind: 'station', id: String(station.properties.id) };
  }
  // A line's stop counts as the line.
  const layers = ['trip-preview-stops', 'line-previews-hit', 'line-preview-stops'].filter((id) =>
    m.getLayer(id),
  );
  if (!layers.length) return null;
  const features = m.queryRenderedFeatures(box, { layers });
  const stop = features.find((f) => f.layer.id === 'trip-preview-stops');
  if (stop) return { kind: 'stop', stop };
  const keys = [...new Set(features.map((f) => String(f.properties.key)))];
  return keys.length ? { kind: 'lines', keys } : null;
}

/** Of some point features, the one drawn nearest a point on the map, if any. */
function closestTo(
  m: maplibregl.Map,
  point: maplibregl.Point,
  features: maplibregl.MapGeoJSONFeature[],
): maplibregl.MapGeoJSONFeature | null {
  let best: maplibregl.MapGeoJSONFeature | null = null;
  let bestD = Infinity;
  for (const f of features) {
    if (f.geometry.type !== 'Point') continue;
    const [lon, lat] = f.geometry.coordinates;
    const d = m.project([lon, lat]).dist(point);
    if (d < bestD) [best, bestD] = [f, d];
  }
  return best;
}

/**
 * What the label on the map says about what's under the pointer. A station says who stops
 * there, and what a click does: start there, or move the start there.
 */
function hitLabel(
  hit: Hit,
  lines: LinePreview[],
  stations: Map<string, Station>,
  hasStart: boolean,
): Node {
  if (hit.kind === 'station') {
    const station = stations.get(hit.id);
    const label = document.createDocumentFragment();
    if (!station) return label;
    label.append(
      element('strong', 'map-tip-station', station.name),
      element('div', 'map-tip-agencies', station.agencies.join(' · ')),
      element(
        'div',
        'map-tip-action',
        hasStart ? 'Click to move the start here' : 'Click to start here',
      ),
    );
    return label;
  }
  if (hit.kind === 'stop') {
    const { name, time, choosable } = hit.stop.properties;
    const when = time ? ` · ${formatTime(String(time))}` : '';
    return document.createTextNode(`${name}${when}${choosable ? '' : ' (not a choice)'}`);
  }
  // In the list's order, each with its time, stop and the way there.
  const found = inListOrder(hit.keys, lines);
  const label = document.createDocumentFragment();
  for (const line of found.slice(0, MAX_LABELS)) {
    label.append(element('div', 'map-tip-line', lineSummary(line), ...noteOf(line)));
  }
  if (found.length > MAX_LABELS) {
    label.append(element('div', 'map-tip-more', `+${found.length - MAX_LABELS} more`));
  }
  if (found.length === 1) {
    const time = formatTime(found[0].time);
    label.append(element('div', 'map-tip-action', `Click to take the ${time}`));
  }
  return label;
}

function element(tag: string, className: string, ...content: (string | Node)[]): HTMLElement {
  const el = document.createElement(tag);
  el.className = className;
  el.append(...content);
  return el;
}

/**
 * A line on one line: "9:02 AM · 38R 48th Avenue · Beale St & Mission St, 2 min walk". Too
 * long for the space, the route and the stop are cut short, the stop first.
 */
function lineSummary(line: LinePreview): HTMLElement {
  return element(
    'span',
    'line-summary',
    element('strong', 'line-summary-time', formatTime(line.time)),
    '·',
    element('span', 'line-summary-name', line.label),
    '·',
    element('span', 'line-summary-stop', `${line.stop.name},`),
    element('span', 'line-summary-access', accessText(line)),
  );
}

/** A line's transfer note, if it has one, in the colour of its level. */
function noteOf(line: LinePreview): HTMLElement[] {
  return line.note ? [element('span', `line-note issue-${line.note.level}`, line.note.text)] : [];
}

interface MenuEntry {
  content: (string | Node)[];
  /** Shown when the pointer rests on the entry: all of it, if it's cut short. */
  title?: string;
  onChoose: () => void;
  /** The pointer moved onto the entry (true) or off it. */
  onPoint?: (pointing: boolean) => void;
}

interface MenuOptions {
  heading?: string;
  /** Added to the menu's class, for its own styles. */
  className?: string;
  onClose?: () => void;
}

/** A small menu at a point on the map. Choosing an entry closes it. */
function showMenu(
  m: maplibregl.Map,
  at: maplibregl.LngLat,
  entries: MenuEntry[],
  { heading, className, onClose }: MenuOptions = {},
): maplibregl.Popup {
  const popup = new maplibregl.Popup({
    className: className ? `map-menu ${className}` : 'map-menu',
    offset: MENU_OFFSET_PX,
    closeButton: false,
    closeOnClick: false, // The map's click handler closes it.
    maxWidth: 'none', // Set to fit the map (see keepInMap).
  });
  const content = document.createElement('div');
  const list = document.createElement('div');
  list.className = 'map-menu-list';
  list.setAttribute('role', 'menu');
  // The heading stays put while a long list scrolls.
  if (heading) {
    content.append(element('strong', 'map-menu-heading', heading));
    list.setAttribute('aria-label', heading);
  }
  for (const entry of entries) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.setAttribute('role', 'menuitem');
    if (entry.title) button.title = entry.title;
    button.append(...entry.content);
    if (entry.onPoint) {
      button.addEventListener('mouseenter', () => entry.onPoint?.(true));
      button.addEventListener('mouseleave', () => entry.onPoint?.(false));
    }
    button.addEventListener('click', () => {
      popup.remove();
      entry.onChoose();
    });
    list.append(button);
  }
  content.append(list);
  if (onClose) popup.on('close', onClose);
  popup.setLngLat(at).setDOMContent(content).addTo(m);
  keepInMap(m, popup, MENU_OFFSET_PX);
  // The menu goes above or below the point, wherever it fits. On a short map (a phone's) it
  // might fit neither way, so then its list is shortened to fit the larger side (but not to
  // less than two entries or so), and scrolls.
  const y = m.project(at).y;
  const around = popup.getElement().offsetHeight - list.offsetHeight + MENU_OFFSET_PX;
  const room = Math.floor(Math.max(y, m.getContainer().clientHeight - y) - around);
  if (list.offsetHeight > room) {
    list.style.maxHeight = `${Math.max(room, 60)}px`;
    keepInMap(m, popup, MENU_OFFSET_PX); // Placed again for its new height.
  }
  return popup;
}

/**
 * Keeps a label or menu inside the map, which cuts off whatever runs past its sides, and never
 * wider than the map. MapLibre puts it beside its point, which is fine on a wide map. On a narrow
 * one (a phone's, or beside the panel in a small window) it can be wider than half the map, and
 * then runs off a side: instead it goes above the point (below, if there's more room there),
 * slid along to fit, with its tip still at the point.
 */
function keepInMap(m: maplibregl.Map, popup: maplibregl.Popup, offset: number) {
  const el = popup.getElement();
  const tip = el.querySelector<HTMLElement>('.maplibregl-popup-tip');
  const content = el.querySelector<HTMLElement>('.maplibregl-popup-content');
  const map = m.getContainer();
  const { clientWidth: width, clientHeight: height } = map;
  if (content) content.style.maxWidth = `${Math.min(POPUP_MAX_PX, width - 2 * EDGE_PX)}px`;
  if (tip) tip.style.transform = '';
  // Where MapLibre would put it (the anchor is set below only when that doesn't fit).
  popup.options.anchor = undefined;
  popup.setOffset(offset);
  const left = el.getBoundingClientRect().left - map.getBoundingClientRect().left;
  if (left >= EDGE_PX && left + el.offsetWidth <= width - EDGE_PX) return;
  const { x, y } = m.project(popup.getLngLat());
  popup.options.anchor = 'bottom';
  popup.setOffset([0, -offset]);
  const above = y - offset >= el.offsetHeight || y > height - y;
  if (!above) popup.options.anchor = 'top';
  const w = el.offsetWidth;
  const dx = Math.max(EDGE_PX - (x - w / 2), Math.min(0, width - EDGE_PX - (x + w / 2)));
  popup.setOffset([dx, above ? -offset : offset]);
  // The tip stays on the menu, clear of its rounded corners.
  const reach = Math.max(0, w / 2 - 14);
  if (tip) tip.style.transform = `translateX(${Math.max(-reach, Math.min(reach, -dx))}px)`;
}

/**
 * Where lines overlap, a click asks which one, in the list's order: by time. Each choice says
 * which trip it takes, from which stop, and any transfer note. Pointing at a choice highlights
 * its line.
 */
function showLineChooser(
  m: maplibregl.Map,
  at: maplibregl.LngLat,
  keys: string[],
  lines: LinePreview[],
  on: { choose: (key: string) => void; hover: (keys: string[]) => void },
): maplibregl.Popup {
  const entries = inListOrder(keys, lines).map((line): MenuEntry => {
    const swatch = document.createElement('span');
    swatch.className = isPale(line.color) ? 'swatch pale' : 'swatch';
    swatch.style.background = line.color ? `#${line.color}` : ACCENT;
    return {
      content: [swatch, element('span', 'line-choice', lineSummary(line), ...noteOf(line))],
      title: [previewText(line), line.note?.text].filter(Boolean).join('\n'),
      onChoose: () => on.choose(line.key),
      onPoint: (pointing) => on.hover(pointing ? [line.key] : []),
    };
  });
  return showMenu(m, at, entries, {
    heading: 'Which line?',
    className: 'line-chooser',
    onClose: () => on.hover([]),
  });
}

/** A transit leg follows its shape when the feed has one, else runs stop to stop. */
function legLine(leg: Leg): [number, number][] | null {
  if (leg.transit) {
    if (leg.transit.geometry && leg.transit.geometry.length > 1) return leg.transit.geometry;
    return leg.transit.stops.map((s) => [s.lon, s.lat]);
  }
  if (leg.path && leg.path.geometry.length > 1) return leg.path.geometry;
  return null;
}

function planBounds(legs: Leg[]): maplibregl.LngLatBounds | null {
  if (!legs.length) return null;
  const bounds = new maplibregl.LngLatBounds();
  for (const leg of legs) {
    bounds.extend([leg.start.place.lon, leg.start.place.lat]);
    bounds.extend([leg.end.place.lon, leg.end.place.lat]);
    legLine(leg)?.forEach((c) => bounds.extend(c));
  }
  return bounds;
}

/** Bounds of the lines' paths and stops, or null when no path has arrived yet. */
function linesBounds(lines: LinePreview[]): maplibregl.LngLatBounds | null {
  const drawn = lines.filter((l) => l.line);
  if (!drawn.length) return null;
  const bounds = new maplibregl.LngLatBounds();
  for (const l of drawn) {
    bounds.extend([l.stop.lon, l.stop.lat]);
    l.line?.forEach((c) => bounds.extend(c));
  }
  return bounds;
}

function legFeatures(legs: Leg[]): FeatureCollection<LineString | Point> {
  const features: Feature<LineString | Point>[] = [];
  for (const leg of legs) {
    const coordinates = legLine(leg);
    if (!coordinates) continue;
    features.push({
      type: 'Feature',
      properties: { mode: leg.mode, color: leg.transit?.color ? `#${leg.transit.color}` : null },
      geometry: { type: 'LineString', coordinates },
    });
  }
  if (legs.length) {
    const first = legs[0].start.place;
    const last = legs[legs.length - 1].end.place;
    features.push(point(first, { end: 'start' }), point(last, { end: 'end' }));
  }
  return { type: 'FeatureCollection', features };
}

/**
 * The rail and ferry lines, each in its colour faded towards white; a pale one (Caltrain's grey,
 * BART's yellow) in grey, as its stations' edges are, or it would fade away.
 */
function networkFeatures(lines: NetworkLine[]): FeatureCollection<LineString> {
  return {
    type: 'FeatureCollection',
    features: lines.map((l) => ({
      type: 'Feature',
      properties: { color: fade(isPale(l.color) ? null : l.color, NETWORK_FADE) },
      geometry: { type: 'LineString', coordinates: l.geometry },
    })),
  };
}

/** The stations, with their tier and colours; the rest is looked up by ID. */
function stationFeatures(stations: Station[]): FeatureCollection<Point> {
  return {
    type: 'FeatureCollection',
    features: stations.map((s) => point(s, { id: s.id, tier: s.tier, ...colors(s.color) })),
  };
}

function lineFeatures(lines: LinePreview[]): FeatureCollection<LineString | Point> {
  const features: Feature<LineString | Point>[] = [];
  for (const l of lines) {
    const properties = { key: l.key, ...colors(l.color) };
    if (l.line && l.line.length > 1) {
      features.push({
        type: 'Feature',
        properties,
        geometry: { type: 'LineString', coordinates: l.line },
      });
    }
    features.push(point(l.stop, properties));
  }
  return { type: 'FeatureCollection', features };
}

function previewFeatures(preview: TripPreview | null): FeatureCollection<LineString | Point> {
  if (!preview) return { type: 'FeatureCollection', features: [] };
  const color = colors(preview.color);
  return {
    type: 'FeatureCollection',
    features: [
      ...lineCollection(preview.line.length > 1 ? [preview.line] : [], color).features,
      ...preview.stops.map((s) =>
        point(s, {
          name: s.name,
          ...color,
          sequence: s.sequence ?? null,
          time: s.time ?? null,
          choosable: s.choosable ?? false,
        }),
      ),
    ],
  };
}

/** A route colour (hex without '#'), and the edge it needs if pale, as feature properties. */
function colors(hex: string | null | undefined) {
  return { color: hex ? `#${hex}` : null, edge: isPale(hex) ? PALE_EDGE : null };
}

function lineCollection(
  coords: [number, number][][],
  properties: Record<string, unknown> = {},
): FeatureCollection<LineString> {
  return {
    type: 'FeatureCollection',
    features: coords.map((coordinates) => ({
      type: 'Feature',
      properties,
      geometry: { type: 'LineString', coordinates },
    })),
  };
}

function point(
  p: { lat: number; lon: number },
  properties: Record<string, unknown>,
): Feature<Point> {
  return { type: 'Feature', properties, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } };
}
