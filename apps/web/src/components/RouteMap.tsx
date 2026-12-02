import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { RouteShape } from "@/lib/route-shape";

const TILES = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

/** The theme's colours, read from the CSS tokens so the map follows light and dark. */
function colours() {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  return { tint: read("--tint", "#2f6b63"), ink: read("--map-ink", "#1c1e1c"), card: read("--card", "#ffffff") };
}

/**
 * A small, still map of one route: OpenStreetMap tiles, the legs as lines
 * (dashed where a leg has no geometry), small markers for the stops and a
 * hollow one for the origin, fitted to the route. Not interactive: no
 * dragging, zooming or keyboard focus; the card next to it says it all in
 * words. Leaflet is loaded with this module, which the card mounts lazily
 * (see LazyRouteMap). When tiles cannot load, the lines and markers still
 * show on a plain background.
 */
export default function RouteMap({ shape, className }: { shape: RouteShape; className?: string }) {
  const container = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = container.current;
    if (!el || !shape.bounds) return;
    const map = L.map(el, {
      attributionControl: true,
      zoomControl: false,
      dragging: false,
      touchZoom: false,
      doubleClickZoom: false,
      scrollWheelZoom: false,
      boxZoom: false,
      keyboard: false,
      zoomSnap: 0.25,
    });
    map.attributionControl.setPrefix(false);
    L.tileLayer(TILES, { attribution: ATTRIBUTION, maxZoom: 18 }).addTo(map);

    const layers = L.layerGroup().addTo(map);
    const draw = () => {
      const c = colours();
      layers.clearLayers();
      for (const line of shape.lines) {
        L.polyline(line.points, {
          color: c.tint,
          weight: 3,
          opacity: 0.9,
          interactive: false,
          ...(line.straight ? { dashArray: "4 6", color: c.ink, opacity: 0.55, weight: 2 } : {}),
        }).addTo(layers);
      }
      for (const marker of shape.markers) {
        L.circleMarker(marker.at, {
          interactive: false,
          radius: marker.kind === "origin" ? 6 : 4.5,
          weight: 2,
          color: marker.kind === "origin" ? c.ink : c.card,
          fillColor: marker.kind === "origin" ? c.card : c.tint,
          fillOpacity: 1,
        }).addTo(layers);
      }
    };
    draw();
    map.fitBounds(shape.bounds, { padding: [18, 18], maxZoom: 11 });

    // The system can switch between light and dark while the page is open.
    const scheme = window.matchMedia?.("(prefers-color-scheme: dark)");
    scheme?.addEventListener("change", draw);
    return () => {
      scheme?.removeEventListener("change", draw);
      map.remove();
    };
  }, [shape]);

  return <div ref={container} className={className} />;
}
