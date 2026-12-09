// Ideas as the stop detail and the "To book ahead" list show them.
import type { ItineraryView } from "@/lib/types";

/**
 * A link's host, as people recognise a site: "visitbath.co.uk" for
 * https://www.visitbath.co.uk/things-to-do. Null when it is not an http(s)
 * link, so nothing else is ever shown as one.
 */
export function linkHost(link: string | null | undefined): string | null {
  if (!link) return null;
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  return url.hostname.replace(/^www\./i, "") || null;
}

export interface BookAheadGroup {
  stopId: string;
  placeName: string;
  items: Array<{ ideaId: string; title: string; link: string | null }>;
}

/**
 * Everything flagged "book ahead" in one itinerary, grouped by stop in route
 * order. The summary lists them already; the grouping follows the stops so
 * the order holds whatever order the summary uses.
 */
export function groupBookAhead(itinerary: Pick<ItineraryView, "stops" | "summary">): BookAheadGroup[] {
  const order = new Map(itinerary.stops.map((s, i) => [s.id, i]));
  const groups = new Map<string, BookAheadGroup>();
  for (const item of itinerary.summary.bookAhead) {
    // Chosen connections to book (decision 58) are not grouped by stop; the
    // screens for them come later.
    if (item.type !== "idea") continue;
    let group = groups.get(item.stopId);
    if (!group) {
      group = { stopId: item.stopId, placeName: item.placeName, items: [] };
      groups.set(item.stopId, group);
    }
    group.items.push({ ideaId: item.ideaId, title: item.title, link: item.link });
  }
  const rank = (id: string) => order.get(id) ?? Number.MAX_SAFE_INTEGER;
  return [...groups.values()].sort((a, b) => rank(a.stopId) - rank(b.stopId));
}
