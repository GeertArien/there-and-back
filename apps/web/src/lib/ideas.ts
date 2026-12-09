// Ideas as the stop detail and the "To book ahead" list show them.
import type { IdeaKind } from "@there-and-back/core";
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

// --- Kinds (decision 58) ------------------------------------------------------------

/**
 * The kinds in the order a place's ideas are read: where to eat first (the
 * question people ask most on the way), then what to see and do, getting
 * around, and the rest.
 */
export const IDEA_KIND_ORDER = ["eat", "see", "do", "transport", "other"] as const satisfies readonly IdeaKind[];

export const IDEA_KIND_LABELS: Record<IdeaKind, string> = {
  eat: "Eat",
  see: "See",
  do: "Do",
  transport: "Getting around",
  other: "Other",
};

/** A stored kind as the app reads it: anything unknown (an older server) is "other". */
export function kindOf(idea: { kind?: string | null }): IdeaKind {
  return (IDEA_KIND_ORDER as readonly string[]).includes(idea.kind ?? "") ? (idea.kind as IdeaKind) : "other";
}

/**
 * A place's ideas in kind order (their own order within a kind), each
 * marked when it starts a kind's group. Headings only once some idea has a
 * kind: a list of ideas from before kinds (all "other") stays as it was,
 * without a lone "Other" over it.
 */
export function ideasByKind<T extends { kind?: string | null }>(ideas: T[]): Array<{ idea: T; kind: IdeaKind; heading: string | null }> {
  const grouped = ideas.some((i) => kindOf(i) !== "other");
  const rank = (i: T) => IDEA_KIND_ORDER.indexOf(kindOf(i));
  // A stable sort keeps the order the place gave them inside each kind.
  const sorted = grouped ? [...ideas].sort((a, b) => rank(a) - rank(b)) : ideas;
  return sorted.map((idea, i) => {
    const kind = kindOf(idea);
    const starts = grouped && (i === 0 || kindOf(sorted[i - 1]!) !== kind);
    return { idea, kind, heading: starts ? IDEA_KIND_LABELS[kind] : null };
  });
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
