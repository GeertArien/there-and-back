import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { gestureHint, mapHandlers, wheelAction } from "@/lib/map-gestures";
import { markerLabel } from "@/lib/map-popups";
import type { MapPopup, RouteLine, RouteMarker, RouteShape } from "@/lib/route-shape";
import { cn } from "@/lib/utils";

const TILES = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

/** The theme's colours, read from the CSS tokens so the map follows light and dark. */
function colours() {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  return {
    tint: read("--tint", "#2f6b63"),
    ink: read("--map-ink", "#1c1e1c"),
    card: read("--card", "#ffffff"),
    connection: read("--connection", "#2f5f8a"),
  };
}

/** A device whose main pointer is a finger. */
function touchFirst(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
}

export interface RouteMapProps {
  shape: RouteShape;
  className?: string;
  /**
   * Zoom buttons, "Fit the route", dragging, pinching and the scroll wheel
   * under the click-to-activate rule (lib/map-gestures.ts), and markers
   * and lines that can be clicked. Off for the still maps on the cards.
   */
  interactive?: boolean;
  /** Each marker's name next to it (the two ends of a leg). */
  labels?: boolean;
  /** The markers shown highlighted, by key (one, or a group of the Places list); linked with a list next to the map. */
  highlight?: string | readonly string[] | null;
  /** The pointer or focus is on a marker (its key), or left it (null). */
  onHighlight?: (key: string | null) => void;
  /** A marker was clicked or chosen with the keyboard. */
  onSelect?: (key: string) => void;
  /** A link in a popup or a marker with `href` was followed; the page navigates in the app. */
  onNavigate?: (href: string) => void;
  /** Show one marker: pan to it and open its popup. A new object each time it is asked. */
  show?: { key: string } | null;
}

/**
 * A route map: OpenStreetMap tiles, the legs as lines (dashed where a leg
 * has no geometry), the stops and a hollow marker for the origin, fitted to
 * the route. Still on the cards (no dragging, zooming or keyboard focus;
 * the card says it all in words). Interactive on the pages of an itinerary,
 * a leg, a place and a stop: the stops numbered in route order, popups for
 * stops and legs, zoom buttons and "Fit the route". Leaflet is loaded with
 * this module, which LazyRouteMap mounts when its place comes near. When
 * tiles cannot load, the lines and markers still show on a plain background.
 *
 * The map is made once; a new shape redraws its layers and only refits the
 * view when what is drawn moved, so a live update does not undo a zoom.
 */
export default function RouteMap({
  shape,
  className,
  interactive = false,
  labels = false,
  highlight = null,
  onHighlight,
  onSelect,
  onNavigate,
  show = null,
}: RouteMapProps) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layersRef = useRef<L.LayerGroup | null>(null);
  const markersRef = useRef(new Map<string, L.Marker | L.CircleMarker>());
  const linesRef = useRef(new Map<string, KeyedLine>());
  const fittedRef = useRef<string | null>(null);
  const fitRef = useRef<() => void>(() => {});
  const boundsRef = useRef(shape.bounds);
  // The latest callbacks, so the map need not be made again when they change.
  const callbacks = useRef({ onHighlight, onSelect, onNavigate });
  const [active, setActive] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  useEffect(() => {
    callbacks.current = { onHighlight, onSelect, onNavigate };
    boundsRef.current = shape.bounds;
  });

  // The map itself, once.
  useEffect(() => {
    const el = container.current;
    if (!el) return;
    const markers = markersRef.current;
    const touch = touchFirst();
    const start = mapHandlers({ touchFirst: touch, active: false });
    const map = L.map(el, {
      attributionControl: true,
      zoomControl: false,
      dragging: interactive && start.dragging,
      touchZoom: interactive && start.touchZoom,
      doubleClickZoom: interactive,
      // Always on underneath; the guard below decides whether a wheel turn reaches it.
      scrollWheelZoom: interactive,
      boxZoom: interactive,
      keyboard: interactive,
      zoomSnap: 0.25,
    });
    mapRef.current = map;
    map.attributionControl.setPrefix(false);
    L.tileLayer(TILES, { attribution: ATTRIBUTION, maxZoom: 18 }).addTo(map);
    layersRef.current = L.layerGroup().addTo(map);

    // Whether the view is still the whole route: then a change of size
    // (the assistant docked beside the page) fits it again; once someone
    // has moved or zoomed the map, their view stays.
    let showingAll = false;
    let fitting = false;
    // Leaflet ignores a new view while a zoom is animating; a fit asked for then waits for it to end.
    let zooming = false;
    map.on("zoomanim", () => (zooming = true));
    map.on("zoomend", () => (zooming = false));
    fitRef.current = () => {
      const b = boundsRef.current;
      if (!b) return;
      if (zooming) {
        map.once("zoomend", () => fitRef.current());
        return;
      }
      fitting = true;
      map.fitBounds(b, fitOptions(interactive, labels));
      fitting = false;
      showingAll = true;
    };
    map.on("movestart", () => {
      if (!fitting) showingAll = false;
    });

    const cleanups: Array<() => void> = [];
    if (interactive) {
      L.control.zoom({ position: "topright", zoomInTitle: "Zoom in", zoomOutTitle: "Zoom out" }).addTo(map);
      new FitControl(() => fitRef.current()).addTo(map);
      // The container is focusable (arrow keys pan, + and − zoom); say what it is.
      el.setAttribute("role", "group");
      el.setAttribute("aria-label", "Map: arrow keys move it, plus and minus zoom");

      let hintTimer: ReturnType<typeof setTimeout> | undefined;
      const flash = (text: string) => {
        setHint(text);
        clearTimeout(hintTimer);
        hintTimer = setTimeout(() => setHint(null), 1600);
      };
      let isActive = false;
      const setMode = (next: boolean) => {
        if (next === isActive) return;
        isActive = next;
        setActive(next);
        const h = mapHandlers({ touchFirst: touch, active: next });
        if (h.dragging) map.dragging.enable();
        else map.dragging.disable();
        if (next) setHint(null);
      };
      // Capture phase: a wheel turn that is the page's never reaches Leaflet, so the page scrolls.
      const onWheel = (e: WheelEvent) => {
        if (wheelAction({ active: isActive, ctrlKey: e.ctrlKey }) === "page") {
          e.stopPropagation();
          flash(gestureHint("wheel"));
        }
      };
      let touchStart: { x: number; y: number } | null = null;
      const onTouchStart = (e: TouchEvent) => {
        touchStart = e.touches.length === 1 ? { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY } : null;
      };
      const onTouchMove = (e: TouchEvent) => {
        if (isActive || !touchStart || e.touches.length !== 1) return;
        const t = e.touches[0]!;
        if (Math.abs(t.clientY - touchStart.y) + Math.abs(t.clientX - touchStart.x) > 12) {
          touchStart = null;
          flash(gestureHint("touch-drag"));
        }
      };
      const onFocusIn = () => setMode(true);
      const onFocusOut = (e: FocusEvent) => {
        if (!(e.relatedTarget instanceof Node && el.contains(e.relatedTarget))) setMode(false);
      };
      el.addEventListener("wheel", onWheel, { capture: true });
      el.addEventListener("touchstart", onTouchStart, { passive: true });
      el.addEventListener("touchmove", onTouchMove, { passive: true });
      el.addEventListener("focusin", onFocusIn);
      el.addEventListener("focusout", onFocusOut);
      cleanups.push(() => {
        clearTimeout(hintTimer);
        el.removeEventListener("wheel", onWheel, { capture: true });
        el.removeEventListener("touchstart", onTouchStart);
        el.removeEventListener("touchmove", onTouchMove);
        el.removeEventListener("focusin", onFocusIn);
        el.removeEventListener("focusout", onFocusOut);
      });
    }

    // The page's layout can change the map's size (a docked assistant, a rotation).
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(() => {
        map.invalidateSize({ animate: false });
        if (showingAll) fitRef.current();
      });
      observer.observe(el);
      cleanups.push(() => observer.disconnect());
    }

    return () => {
      for (const clean of cleanups) clean();
      map.remove();
      mapRef.current = null;
      layersRef.current = null;
      markers.clear();
      fittedRef.current = null;
    };
  }, [interactive, labels]);

  // What is drawn: again for every new shape, and when the system switches between light and dark.
  useEffect(() => {
    const map = mapRef.current;
    const layers = layersRef.current;
    if (!map || !layers) return;
    const draw = () => {
      const c = colours();
      layers.clearLayers();
      markersRef.current.clear();
      linesRef.current.clear();
      for (const line of shape.lines) {
        const drawn = drawLine(line, layers, c, interactive, {
          onNavigate: (href) => callbacks.current.onNavigate?.(href),
          onHighlight: (key) => callbacks.current.onHighlight?.(key),
        });
        if (line.key) linesRef.current.set(line.key, drawn);
      }
      const stops = shape.markers.filter((m) => m.kind === "stop").length;
      for (const marker of shape.markers) {
        const layer = interactive
          ? drawMarker(marker, layers, stops, labels, {
              onHighlight: (key) => callbacks.current.onHighlight?.(key),
              onSelect: (key) => callbacks.current.onSelect?.(key),
              onNavigate: (href) => callbacks.current.onNavigate?.(href),
            })
          : drawDot(marker, layers, c);
        markersRef.current.set(marker.key, layer);
      }
    };
    draw();
    // Fit once per distinct extent; a refetch with the same route keeps the reader's view.
    const key = JSON.stringify(shape.bounds);
    if (shape.bounds && fittedRef.current !== key) {
      fittedRef.current = key;
      fitRef.current();
    }
    const scheme = window.matchMedia?.("(prefers-color-scheme: dark)");
    scheme?.addEventListener("change", draw);
    return () => scheme?.removeEventListener("change", draw);
  }, [shape, interactive, labels]);

  // The highlighted marker, linked with the list next to the map. A
  // connection's key lights up its line and both its ends ("<id>:from", "<id>:to").
  useEffect(() => {
    const keys = typeof highlight === "string" ? [highlight] : (highlight ?? []);
    const isHot = (key: string) => keys.includes(key) || keys.includes(key.split(":")[0]!);
    for (const [key, layer] of markersRef.current) {
      if (!(layer instanceof L.Marker)) continue;
      const hot = isHot(key);
      layer.getElement()?.classList.toggle("is-hot", hot);
      layer.setZIndexOffset(hot ? 1000 : 0);
    }
    for (const [key, line] of linesRef.current) {
      line.drawn.setStyle({ weight: keys.includes(key) ? line.weight + 2 : line.weight });
    }
  }, [highlight, shape]);

  // "Show on map": open the marker's popup, which also pans it into view;
  // for a connection, its line's popup at the middle of the line.
  useEffect(() => {
    if (!show) return;
    const map = mapRef.current;
    if (!map) return;
    const layer = markersRef.current.get(show.key);
    if (layer) {
      if (layer.getPopup()) layer.openPopup();
      else map.panTo(layer.getLatLng());
      return;
    }
    const line = linesRef.current.get(show.key);
    if (!line) return;
    const middle = line.drawn.getCenter();
    if (line.hit?.getPopup()) line.hit.openPopup(middle);
    else map.panTo(middle);
  }, [show]);

  return (
    <div className={cn(className, "isolate")}>
      <div
        ref={container}
        className={cn("absolute inset-0 rounded-[inherit] outline-none", interactive && "focus-visible:ring-2 focus-visible:ring-ring")}
      />
      {interactive ? (
        // Says, quietly, that the map now has the scroll wheel and one finger; and why it did not.
        <p
          aria-hidden
          className={cn(
            "pointer-events-none absolute inset-x-0 bottom-6 z-[1000] mx-auto w-fit max-w-[90%] rounded-md bg-card/95 px-3 py-1.5 text-center text-sm text-foreground shadow-sm transition-opacity duration-300",
            hint ? "opacity-100" : "opacity-0",
          )}
        >
          {hint}
        </p>
      ) : null}
      {interactive && active ? <span className="pointer-events-none absolute inset-0 z-[999] rounded-[inherit] ring-2 ring-tint/40 ring-inset" aria-hidden /> : null}
    </div>
  );
}

/**
 * Room around the route when it is fitted: on an interactive map the zoom
 * buttons take the top right, and names shown above the pins need room at
 * the top, so nothing drawn ends up under them.
 */
function fitOptions(interactive: boolean, labels: boolean): L.FitBoundsOptions {
  if (!interactive) return { padding: [18, 18], maxZoom: 11 };
  return { paddingTopLeft: [28, labels ? 52 : 32], paddingBottomRight: [64, 28], maxZoom: 11 };
}

/** "Fit the route": back to the whole route after zooming and panning. */
const FitControl = L.Control.extend({
  options: { position: "topright" as L.ControlPosition },
  initialize(this: L.Control & { _fit: () => void }, fit: () => void) {
    this._fit = fit;
  },
  onAdd(this: L.Control & { _fit: () => void }) {
    const bar = L.DomUtil.create("div", "leaflet-bar leaflet-control");
    const button = L.DomUtil.create("button", "map-fit-button", bar);
    button.type = "button";
    button.title = "Fit the route";
    button.setAttribute("aria-label", "Fit the route");
    // Four corners pointing out: lucide's "maximize", drawn inline so no icon font loads.
    button.innerHTML =
      '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg>';
    L.DomEvent.disableClickPropagation(bar);
    L.DomEvent.on(button, "click", () => this._fit());
    return bar;
  },
}) as unknown as new (fit: () => void) => L.Control;

/** A popup's content as elements; its link navigates in the app on a plain click. */
function popupContent(popup: MapPopup, onNavigate: (href: string) => void): HTMLElement {
  const root = document.createElement("div");
  root.className = "map-popup";
  if (popup.image) {
    // Fixed in size (CSS), so the popup opens at its final size and does not jump when the picture arrives.
    const img = document.createElement("img");
    img.className = "map-popup-image";
    img.src = popup.image.src;
    img.alt = "";
    img.title = popup.image.credit;
    img.loading = "lazy";
    img.decoding = "async";
    img.referrerPolicy = "no-referrer";
    img.addEventListener("error", () => img.remove());
    root.append(img);
  }
  const title = document.createElement("p");
  title.className = "map-popup-title";
  title.textContent = popup.title;
  root.append(title);
  for (const line of popup.detail) {
    const p = document.createElement("p");
    p.className = "map-popup-detail";
    p.textContent = line;
    root.append(p);
  }
  if (popup.link) {
    const a = document.createElement("a");
    a.className = "map-popup-link";
    a.href = popup.link.href;
    a.textContent = popup.link.label;
    const href = popup.link.href;
    a.addEventListener("click", (e) => {
      // A new tab or window stays the browser's.
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      onNavigate(href);
    });
    root.append(a);
  }
  return root;
}

const POPUP: L.PopupOptions = { maxWidth: 260, minWidth: 160, autoPanPadding: [24, 24], className: "map-popup-frame" };

/** A drawn line that a row of the list can light up (a chosen connection's). */
interface KeyedLine {
  drawn: L.Polyline;
  weight: number;
  /** The wide invisible line that takes clicks and holds the popup, on interactive maps. */
  hit?: L.Polyline;
}

function drawLine(
  line: RouteLine,
  layers: L.LayerGroup,
  c: ReturnType<typeof colours>,
  interactive: boolean,
  on: { onNavigate: (href: string) => void; onHighlight: (key: string | null) => void },
): KeyedLine {
  // Three looks that never mix: a routed road (solid green), a leg without
  // a route (thin ink dashes), a chosen connection (long blue dashes, a
  // flight on an arc), which is drawn between its ends, not along a route.
  const base: L.PolylineOptions =
    line.kind === "connection"
      ? { color: c.connection, opacity: 0.9, weight: 3, dashArray: line.mode === "flight" ? "2 7" : "12 8" }
      : line.straight
        ? { color: c.ink, opacity: 0.55, weight: 2, dashArray: "4 6" }
        : { color: c.tint, opacity: 0.9, weight: 3.5 };
  const drawn = L.polyline(line.points, { ...base, interactive: false, lineCap: "round", lineJoin: "round" }).addTo(layers);
  // A leg with a ferry or car shuttle train: a dotted stripe along the whole leg (where on it is not known).
  if (line.crossing === "yes") {
    L.polyline(line.points, { color: c.card, weight: 1.5, opacity: 0.95, dashArray: "1 6", lineCap: "round", interactive: false }).addTo(layers);
  }
  const keyed: KeyedLine = { drawn, weight: base.weight ?? 3 };
  if (!interactive || !line.popup) return keyed;
  // A wide, invisible line over it: a thin line is hard to hit, above all with a finger.
  const hit = L.polyline(line.points, {
    color: c.tint,
    opacity: 0,
    weight: 18,
    interactive: true,
    className: line.kind === "connection" ? "map-leg-hit map-connection-hit" : "map-leg-hit",
  }).addTo(layers);
  keyed.hit = hit;
  hit.bindPopup(() => popupContent(line.popup!, on.onNavigate), POPUP);
  hit.on("mouseover", () => {
    drawn.setStyle({ weight: keyed.weight + 2 });
    if (line.key) on.onHighlight(line.key);
  });
  hit.on("mouseout", () => {
    drawn.setStyle({ weight: keyed.weight });
    if (line.key) on.onHighlight(null);
  });
  return keyed;
}

/** The still maps' markers: small dots, the origin hollow. */
function drawDot(marker: RouteMarker, layers: L.LayerGroup, c: ReturnType<typeof colours>) {
  const origin = marker.kind === "origin";
  if (marker.kind === "port") {
    // A connection's end: hollow, in the connection's colour, smaller than a stop.
    return L.circleMarker(marker.at, { interactive: false, radius: 3.5, weight: 2, color: c.connection, fillColor: c.card, fillOpacity: 1 }).addTo(layers);
  }
  return L.circleMarker(marker.at, {
    interactive: false,
    radius: origin ? 6 : 4.5,
    weight: 2,
    color: origin ? c.ink : c.card,
    fillColor: origin ? c.card : c.tint,
    fillOpacity: 1,
  }).addTo(layers);
}

/** The interactive maps' markers: numbered pins, a hollow ring for the origin, a dot for a place. */
function drawMarker(
  marker: RouteMarker,
  layers: L.LayerGroup,
  stopCount: number,
  labels: boolean,
  on: { onHighlight: (key: string | null) => void; onSelect: (key: string) => void; onNavigate: (href: string) => void },
) {
  const kind =
    marker.kind === "origin"
      ? "map-pin-origin"
      : marker.kind === "port"
        ? "map-pin-port"
        : marker.number !== null
          ? "map-pin-stop"
          : "map-pin-place";
  const size = marker.number !== null ? 26 : marker.kind === "origin" ? 18 : marker.kind === "port" ? 12 : 16;
  const icon = L.divIcon({
    className: "map-marker",
    html: `<span class="map-pin ${kind}">${marker.number ?? ""}</span>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    popupAnchor: [0, -size / 2],
    tooltipAnchor: [0, -size / 2],
  });
  const clickable = Boolean(marker.popup || marker.href);
  const layer = L.marker(marker.at, { icon, keyboard: clickable, interactive: true, riseOnHover: true, autoPanOnFocus: true });
  // The element exists once the marker is on the map, which waits for the map's first view.
  layer.on("add", () => {
    const el = layer.getElement();
    if (!el) return;
    el.setAttribute("aria-label", markerLabel(marker, stopCount, marker.popup?.detail[0]));
    if (!clickable) el.setAttribute("aria-hidden", "true");
    el.addEventListener("focus", () => on.onHighlight(marker.key));
    el.addEventListener("blur", () => on.onHighlight(null));
    // Leaflet answers Enter; Space is a button's other key.
    el.addEventListener("keydown", (e) => {
      if (e.key === " ") {
        e.preventDefault();
        layer.fire("click");
        if (marker.popup) layer.openPopup();
      }
    });
  });
  layer.addTo(layers);
  if (marker.popup) layer.bindPopup(() => popupContent(marker.popup!, on.onNavigate), POPUP);
  if (labels || marker.href) {
    // The name beside the pin: always for a leg's two ends, on hover for the Places map.
    layer.bindTooltip(marker.name, { direction: "top", permanent: labels, className: "map-label", opacity: 1 });
  }
  layer.on("click", () => {
    // Clicking moves focus about inside the map (Leaflet focuses its container); the click itself says which stop.
    on.onHighlight(marker.key);
    on.onSelect(marker.key);
    if (marker.href && !marker.popup) on.onNavigate(marker.href);
  });
  layer.on("mouseover", () => on.onHighlight(marker.key));
  layer.on("mouseout", () => on.onHighlight(null));
  return layer;
}
