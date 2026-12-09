// Ideas as the stop detail and the "To book ahead" list show them.
import type { BookAheadItem, ItineraryView } from "@/lib/types";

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
    // Chosen connections to book (decision 59) are not grouped by stop: see bookAheadEntries.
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

/** A chosen connection to book (decision 59), as the book-ahead list shows it. */
export type BookAheadConnection = Extract<BookAheadItem, { type: "connection" }>;

/** One entry of the book-ahead list: a stop with its ideas, or a connection. */
export type BookAheadEntry = { kind: "stop"; group: BookAheadGroup } | { kind: "connection"; connection: BookAheadConnection };

/**
 * The whole book-ahead list in route order: the stops' groups of ideas
 * (groupBookAhead) and, between them where they come in the route, every
 * chosen connection, since a ferry or a flight is booked ahead too.
 */
export function bookAheadEntries(itinerary: Pick<ItineraryView, "stops" | "summary"> & { items?: ItineraryView["items"] }): BookAheadEntry[] {
  const order = new Map((itinerary.items ?? itinerary.stops.map((s) => ({ id: s.id }))).map((item, i) => [item.id, i]));
  const rank = (id: string) => order.get(id) ?? Number.MAX_SAFE_INTEGER;
  const entries: Array<{ entry: BookAheadEntry; at: number }> = [
    ...groupBookAhead(itinerary).map((group) => ({ entry: { kind: "stop" as const, group }, at: rank(group.stopId) })),
    ...itinerary.summary.bookAhead
      .filter((item): item is BookAheadConnection => item.type === "connection")
      .map((connection) => ({ entry: { kind: "connection" as const, connection }, at: rank(connection.connectionId) })),
  ];
  // A stable sort: entries the order does not know keep the summary's order, at the end.
  return entries.sort((a, b) => a.at - b.at).map((e) => e.entry);
}
