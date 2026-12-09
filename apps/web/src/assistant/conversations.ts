// The trip's stored conversations as the panel lists and opens them
// (decision 58 for the server, 59 for these choices). Pure functions, so the
// rules are tested without a browser.
import type { ConversationView } from "@/lib/api";
import type { KeyValueStorage } from "@/lib/stores/settings";
import type { ChatContext } from "./stream";

/** What a page is about, for "conversations about this": a place or an itinerary. */
export interface PageSubject {
  type: "place" | "itinerary";
  id: string;
}

/**
 * The subject of the page the person is on. A leg belongs to its
 * itinerary; a stop's page has only the stop's id (its place is not in the
 * address), so it is about nothing in particular, like the lists.
 */
export function pageSubject(context: ChatContext | null): PageSubject | null {
  if (!context) return null;
  if (context.view === "place" && context.placeId) return { type: "place", id: context.placeId };
  if ((context.view === "itinerary" || context.view === "leg") && context.itineraryId) return { type: "itinerary", id: context.itineraryId };
  return null;
}

/** What a new conversation, not saved yet, will be about; its name for the header. */
export interface NewSubject extends PageSubject {
  name: string;
}

export const isAbout = (conversation: Pick<ConversationView, "subject">, subject: PageSubject | null): boolean =>
  subject !== null && conversation.subject.type === subject.type && conversation.subject.id === subject.id;

/** Newest activity first, whatever order they came in. */
export function newestFirst<T extends Pick<ConversationView, "lastMessageAt">>(list: T[]): T[] {
  return [...list].sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt));
}

/**
 * Which conversation the panel opens (decision 59):
 * 1. on a place's or an itinerary's page with conversations about it, the
 *    one this device last had open if it is one of them, else the newest of
 *    them, unless the person picked a conversation themselves during this
 *    visit (then that one stays, `picked`);
 * 2. the one this device last had open for the trip, if it still exists;
 * 3. the trip's latest;
 * 4. none: an empty new conversation about the whole trip.
 */
export function chooseConversation(input: {
  conversations: Pick<ConversationView, "id" | "subject" | "lastMessageAt">[];
  /** The id this device remembers for the trip. */
  remembered: string | null;
  subject: PageSubject | null;
  /** The person chose a conversation (or a new one) during this visit; its id, or null for a new one. */
  picked?: { id: string | null } | null;
}): string | null {
  const list = newestFirst(input.conversations);
  const exists = (id: string | null) => id !== null && list.some((c) => c.id === id);
  if (input.picked) {
    // A new conversation stays new; a picked one that was deleted since falls back to the rule.
    if (input.picked.id === null) return null;
    if (exists(input.picked.id)) return input.picked.id;
  }
  const about = list.filter((c) => isAbout(c, input.subject));
  if (about.length > 0) return about.some((c) => c.id === input.remembered) ? input.remembered : about[0]!.id;
  if (exists(input.remembered)) return input.remembered;
  return list[0]?.id ?? null;
}

/**
 * The list as the panel shows it: what is about this page first, under
 * "About Bath", then everything else. Without conversations about the page,
 * one group without a heading.
 */
export function groupConversations<T extends Pick<ConversationView, "subject" | "lastMessageAt">>(
  conversations: T[],
  subject: PageSubject | null,
  subjectName: string | null,
): Array<{ heading: string | null; conversations: T[] }> {
  const list = newestFirst(conversations);
  const about = list.filter((c) => isAbout(c, subject));
  const rest = list.filter((c) => !isAbout(c, subject));
  if (about.length === 0) return rest.length ? [{ heading: null, conversations: rest }] : [];
  const name = subjectName ?? about[0]!.subject.name;
  const groups = [{ heading: `About ${name}`, conversations: about }];
  if (rest.length) groups.push({ heading: "Other conversations", conversations: rest });
  return groups;
}

/** What the panel shows about the page: what a new conversation here would be about, and the "Looking at" line. */
export interface PageDescription {
  subject: NewSubject | null;
  /** "Looking at: Bath": what the assistant is told about the page, shown above the message box. */
  line: string | null;
}

/**
 * The page in words, from the address and the trip's lists. A stop's page
 * is about its place (the same ideas and conversations); a leg's about its
 * itinerary.
 */
export function describePage(
  context: ChatContext | null,
  trip: {
    places: Array<{ id: string; name: string }>;
    itineraries: Array<{ id: string; name: string; stops: Array<{ stopId: string; placeId: string; placeName: string }> }>;
  } | null,
): PageDescription {
  if (!context) return { subject: null, line: null };
  const itinerary = context.itineraryId ? trip?.itineraries.find((it) => it.id === context.itineraryId) : undefined;
  switch (context.view) {
    case "place": {
      const place = trip?.places.find((p) => p.id === context.placeId);
      return place ? { subject: { type: "place", id: place.id, name: place.name }, line: `Looking at: ${place.name}` } : { subject: null, line: null };
    }
    case "stop": {
      for (const it of trip?.itineraries ?? []) {
        const stop = it.stops.find((s) => s.stopId === context.stopId);
        if (stop) return { subject: { type: "place", id: stop.placeId, name: stop.placeName }, line: `Looking at: ${stop.placeName} in ${it.name}` };
      }
      return { subject: null, line: null };
    }
    case "itinerary":
      return itinerary ? { subject: { type: "itinerary", id: itinerary.id, name: itinerary.name }, line: `Looking at: ${itinerary.name}` } : { subject: null, line: null };
    case "leg":
      return itinerary
        ? { subject: { type: "itinerary", id: itinerary.id, name: itinerary.name }, line: `Looking at: a leg of ${itinerary.name}` }
        : { subject: null, line: null };
    case "brief":
      return { subject: null, line: "Looking at: the brief" };
    case "itineraries":
      return { subject: null, line: "Looking at: the itineraries" };
    case "places":
      return { subject: null, line: "Looking at: all places" };
    default:
      return { subject: null, line: null };
  }
}

/** A conversation's subject as a short label: the place's or itinerary's name; nothing for the whole trip. */
export function subjectLabel(subject: Pick<ConversationView["subject"], "type" | "name" | "exists">): string | null {
  if (subject.type === "trip") return null;
  return subject.exists ? subject.name : `${subject.name} (removed)`;
}

/**
 * A title from a first message, as the server makes one for a conversation
 * it starts (its first words, about 60 characters): a conversation about a
 * place or an itinerary is made before its first message, so the panel
 * names it.
 */
export function titleFrom(text: string): string {
  const max = 60;
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat || "New conversation";
  const cut = flat.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

// --- Per device -----------------------------------------------------------------------

/** The conversation this device last had open for a trip, kept across visits. */
export const rememberedKey = (tripId: string) => `there-and-back.conversation.${tripId}`;

export function readRemembered(storage: KeyValueStorage | null, tripId: string): string | null {
  try {
    return storage?.getItem(rememberedKey(tripId)) ?? null;
  } catch {
    return null;
  }
}

export function writeRemembered(storage: KeyValueStorage | null, tripId: string, id: string | null): void {
  try {
    if (id) storage?.setItem(rememberedKey(tripId), id);
    else storage?.removeItem(rememberedKey(tripId));
  } catch {
    // Storage full or denied: the rule falls back to the trip's latest.
  }
}

// --- Starting suggestions for a place --------------------------------------------------

/**
 * What a new conversation about a place offers to start with: the owner's
 * three questions for places. Ordinary messages, written out in full so the
 * thread reads naturally and the assistant knows to save what it finds.
 */
export function placeStarters(name: string): Array<{ label: string; message: string; title: string }> {
  return [
    {
      label: "Places to eat",
      title: `Places to eat in ${name}`,
      message: `Look up a few good places to eat and drink, with a link for each, and save the best as ideas for ${name}.`,
    },
    {
      label: "Things to see and do",
      title: `Things to see and do in ${name}`,
      message: `Look up the best things to see and do, with a link for each, and save the best as ideas for ${name}.`,
    },
    {
      label: "Public transport",
      title: `Public transport to and around ${name}`,
      message: `How do we get there and around by public transport? Look up the lines, stations and passes, with links, and save what helps as ideas for ${name}.`,
    },
  ];
}
