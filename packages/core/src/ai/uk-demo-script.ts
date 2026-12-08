import { REQUESTER_LABEL, TRIP_ID_LABEL, featureRequestRepoIn } from "../assistant/prompt.js";
import { isIssueCreateTool, isIssueSearchTool } from "../tool-servers/issue-tools.js";
import type { AgentMessage, AssistantTurnRequest, ToolResultMessage, ToolSpec } from "./provider.js";
import type { ScriptedTurn } from "./scripted-provider.js";

// A deterministic stand-in for a model, for browser tests in CI and demos
// (AI_PROVIDER=scripted). It runs with the fixture routing and geocoding,
// and searches with whatever search tool a tool server offers (under
// AI_PROVIDER=scripted the built-in fixture server, decision 53), so it only uses places recorded in src/geo/fixtures/uk.json and
// every leg of its itineraries is a recorded route under 4.5 hours of driving
// (the Channel Tunnel and the Dart ferry are crossings, not driving).
//
// It is a small state machine over the conversation: the latest "mode"
// message (a flow, or "ideas for <place>") says what it is doing, and the
// tool results since the last user message say how far it got.
//
//   brief_interview flow → get_trip → three questions, one per answer →
//                          update_brief → confirmation and an offer;
//                          "yes" (or "generate options") then runs the
//                          generate flow below
//   generate_options flow → get_trip → create_itinerary ×4 (the trip's
//                          places by placeId, new ones by name) →
//                          get_itinerary ×4 → comparison, naming any place
//                          with stars left out
//   mix_options flow     → get_trip → asks which two to mix (unless the flow
//                          already says); an answer naming Southern Coasts
//                          and Wales and the Marches → get_itinerary ×2 →
//                          create_itinerary "Coast and Wales" from the
//                          sources' stops, at the same places (UK_DEMO_MIX)
//                          → what came from where, and totals
//   "ideas for Bath"     → get_trip → a tool server's search tool (web_search,
//                          else any *web_search) → its page reader (any
//                          *url_read), when there is one, on the first result
//                          → add_idea ×2 on the place → confirmation
//   "read https://…"     → a tool server's page reader → what the page says
//   "star Bath"          → get_trip → update_place (stars 3; "give Bath 2
//                          stars", "unstar Bath" too)
//   "comment on Bath: …" → get_trip → add_place_comment
//   "I wish it could …"  → when the prompt has the feature-request section
//                          (decision 54): a tool server's issue search →
//                          the existing request's link, or a draft and a
//                          question, never filed in this turn; "yes" in
//                          the next message → its issue-creating tool → the
//                          issue's link. Without the section: it cannot.
//   anything else        → a short reply

// --- The demo data -------------------------------------------------------------

interface DemoStop {
  placeName: string;
  lat: number;
  lon: number;
  nights: number;
  /** Why this place; it becomes the place's shared description when the place is new to the trip. */
  description: string;
}

/** Coordinates as recorded in the geo fixture, so the recorded routes apply. */
const P = {
  Canterbury: [51.28003, 1.08025],
  Rye: [50.95119, 0.73277],
  Brighton: [50.82146, -0.14006],
  Bath: [51.38139, -2.3597],
  "Chipping Campden": [52.04967, -1.78139],
  Oxford: [51.75201, -1.25785],
  Cambridge: [52.19758, 0.13915],
  Norwich: [52.62856, 1.2924],
  York: [53.96566, -1.07431],
  Durham: [54.77701, -1.57562],
  Edinburgh: [55.95335, -3.18837],
  Pitlochry: [56.70362, -3.73551],
  Keswick: [54.60098, -3.13758],
  Conwy: [53.28118, -3.8287],
  "Betws-y-Coed": [53.09424, -3.82513],
  "St Davids": [51.88106, -5.26585],
  Tenby: [51.67261, -4.70504],
  "St Ives": [50.21491, -5.47951],
  Dartmouth: [50.35148, -3.58384],
  "Lyme Regis": [50.72529, -2.93456],
  "Stratford-upon-Avon": [52.19278, -1.70634],
  Ludlow: [52.36799, -2.71931],
  Bakewell: [53.21484, -1.67586],
} as const satisfies Record<string, readonly [number, number]>;

function stop(placeName: keyof typeof P, nights: number, description: string): DemoStop {
  const [lat, lon] = P[placeName];
  return { placeName, lat, lon, nights, description };
}

export interface DemoItinerary {
  name: string;
  theme: string;
  stops: DemoStop[];
}

/** Four clearly different 21-night loops from Antwerp (via the Channel). */
export const UK_DEMO_ITINERARIES: DemoItinerary[] = [
  {
    name: "Southern Coasts",
    theme: "Chalk cliffs, Georgian Bath and the Devon and Cornish coast, home through Oxford.",
    stops: [
      stop("Canterbury", 2, "An easy first drive from the tunnel, with the cathedral and the old walled centre."),
      stop("Brighton", 2, "Seaside town with the pier and the Lanes, and walks along the chalk cliffs."),
      stop("Bath", 2, "Roman Baths and Georgian crescents; a city to walk through slowly."),
      stop("Dartmouth", 3, "Harbour town on the river Dart, with coast paths and ferries."),
      stop("St Ives", 4, "The longest stay: beaches, the galleries and the coast path in the far west."),
      stop("Lyme Regis", 3, "Jurassic Coast fossils and the Cobb, on the way back east."),
      stop("Oxford", 3, "Colleges, libraries and the river before the last stretch."),
      stop("Rye", 2, "A quiet medieval hill town close to the tunnel for the drive home."),
    ],
  },
  {
    name: "Grand North",
    theme: "A fast loop to the Highlands and back through the Lakes and north Wales, mostly one or two nights per stop.",
    stops: [
      stop("Canterbury", 1, "A short first day after the crossing."),
      stop("Cambridge", 2, "Colleges and punting on the Cam."),
      stop("Stratford-upon-Avon", 1, "Shakespeare's town, a stepping stone north."),
      stop("Bakewell", 2, "The Peak District: walks, Chatsworth and the famous pudding."),
      stop("York", 2, "The Minster, the walls and the Shambles."),
      stop("Durham", 1, "Cathedral and castle on the river bend."),
      stop("Edinburgh", 2, "The castle, the Old Town and Arthur's Seat."),
      stop("Pitlochry", 2, "The edge of the Highlands: lochs, forest walks and the salmon ladder."),
      stop("Keswick", 3, "Three nights in the Lake District for the fells and Derwentwater."),
      stop("Conwy", 2, "A walled castle town on the north Wales coast."),
      stop("Ludlow", 1, "A food town in the Welsh Marches."),
      stop("Oxford", 1, "One night of colleges on the way back."),
      stop("Rye", 1, "Close to the tunnel for the last morning."),
    ],
  },
  {
    name: "Wales and the Marches",
    theme: "West to the Pembrokeshire coast and up through Snowdonia, back across the middle of England.",
    stops: [
      stop("Canterbury", 2, "Cathedral town for an easy start."),
      stop("Oxford", 2, "Colleges and the Thames on the way west."),
      stop("Ludlow", 2, "Market town in the Marches, known for its food."),
      stop("Tenby", 3, "Beaches and a walled harbour town in Pembrokeshire."),
      stop("St Davids", 2, "Britain's smallest city, with the coast path all around it."),
      stop("Betws-y-Coed", 2, "Waterfalls and forest walks in Snowdonia."),
      stop("Conwy", 2, "Castle and town walls by the sea."),
      stop("Bakewell", 2, "The Peak District on the way back east."),
      stop("Stratford-upon-Avon", 1, "One night for Shakespeare's town."),
      stop("Cambridge", 2, "Colleges and the Backs before heading home."),
      stop("Rye", 1, "A last night close to the tunnel."),
    ],
  },
  {
    name: "Slow Heart of England",
    theme: "Few stops and long stays: Cotswold villages, the university towns and Norfolk, with short drives.",
    stops: [
      stop("Rye", 3, "Settle in slowly in a medieval hill town."),
      stop("Oxford", 3, "Time for the colleges, the museums and the river."),
      stop("Chipping Campden", 4, "A base in the Cotswolds for village walks."),
      stop("Stratford-upon-Avon", 2, "Theatre and Shakespeare's houses."),
      stop("Cambridge", 3, "Colleges, gardens and punting."),
      stop("Norwich", 4, "A relaxed city with the Broads close by."),
      stop("Canterbury", 2, "The cathedral, and a short drive to the tunnel."),
    ],
  },
];

/**
 * What the mix flow builds from two of the options above: the south coast
 * of "Southern Coasts" as far as Cornwall, then Pembrokeshire and the
 * Marches of "Wales and the Marches", home through Oxford and Rye. Every
 * stop is given by a source stop (copyFromStopId), so it is at the same
 * shared place; `nights` is given where it differs from the source, so the
 * whole loop makes 21 nights with every leg a recorded route under 4.5
 * hours.
 */
export const UK_DEMO_MIX = {
  name: "Coast and Wales",
  theme: "The south coast of Southern Coasts as far as Cornwall, then Pembrokeshire and the Marches from Wales and the Marches.",
  sources: ["Southern Coasts", "Wales and the Marches"],
  stops: [
    { from: "Southern Coasts", placeName: "Canterbury", nights: 2 },
    { from: "Southern Coasts", placeName: "Brighton", nights: 2 },
    { from: "Southern Coasts", placeName: "Bath", nights: 1 },
    { from: "Southern Coasts", placeName: "Dartmouth", nights: 2 },
    { from: "Southern Coasts", placeName: "St Ives", nights: 3 },
    { from: "Southern Coasts", placeName: "Lyme Regis", nights: 1 },
    { from: "Wales and the Marches", placeName: "Tenby", nights: 3 },
    { from: "Wales and the Marches", placeName: "St Davids", nights: 2 },
    { from: "Wales and the Marches", placeName: "Ludlow", nights: 2 },
    { from: "Wales and the Marches", placeName: "Oxford", nights: 2 },
    { from: "Southern Coasts", placeName: "Rye", nights: 1 },
  ],
} as const satisfies {
  name: string;
  theme: string;
  sources: readonly [string, string];
  stops: ReadonlyArray<{ from: string; placeName: keyof typeof P; nights: number }>;
};

const QUESTIONS = [
  "How do you like to travel: how many nights per stop, and do you want longer stays in some places? For example: two or three nights, more in cities.",
  "What is the longest drive you want between two stops? For example: about four hours.",
  "Is there anything you do not want to miss? For example: Bath, the Highlands, castles.",
];

// --- Reading the conversation ----------------------------------------------------

type Mode =
  | { kind: "interview"; tripId: string | null; answers: string[] }
  | { kind: "generate"; tripId: string | null }
  | { kind: "mix"; tripId: string | null; request: string | null; since: number }
  | { kind: "ideas"; place: string }
  | { kind: "read"; url: string }
  | { kind: "star"; place: string; stars: number }
  | { kind: "comment"; place: string; text: string }
  /** A wish for something the app cannot do; `file` once the person said yes to the draft. */
  | { kind: "feature"; wish: string; file: boolean }
  | { kind: "other" };

const isInterview = (text: string) => text.includes("complete the brief of trip");
const isGenerate = (text: string) => text.includes("create itinerary options for trip");
const isMix = (text: string) => text.includes("by mixing parts of its existing itineraries");
/** The people's words that the mix flow quotes, when they gave any. */
const flowRequest = (text: string) => /"""\n([\s\S]*?)\n"""/.exec(text)?.[1]?.trim() || null;
const readUrl = (text: string) => /^read (https?:\/\/\S+?)[.!?]?$/i.exec(text.trim())?.[1] ?? null;
const ideasPlace = (text: string) => /ideas for ([\p{L}][\p{L}\s'.-]*?)[\s?!.]*$/iu.exec(text.trim())?.[1]?.trim() ?? null;
/**
 * "star Bath" (3 stars: must see), "give Bath 2 stars", "Unstar Bath.": the
 * place and its stars.
 */
function starRequest(text: string): { place: string; stars: number } | null {
  const give = /^give ([\p{L}][\p{L}\s'.-]*?) ([0-3]) stars?[\s?!.]*$/iu.exec(text.trim());
  if (give) return { place: give[1]!.trim(), stars: Number(give[2]) };
  const m = /^(un)?star ([\p{L}][\p{L}\s'.-]*?)[\s?!.]*$/iu.exec(text.trim());
  return m ? { place: m[2]!.trim(), stars: m[1] ? 0 : 3 } : null;
}

const STAR_WORDS = ["", "maybe", "want to", "must see"];
/** "comment on Bath: lovely in the rain": the place and the comment. */
function commentRequest(text: string): { place: string; text: string } | null {
  const m = /^comment on ([\p{L}][\p{L}\s'.-]*?)\s*:\s*([\s\S]+)$/iu.exec(text.trim());
  return m ? { place: m[1]!.trim(), text: m[2]!.trim() } : null;
}
/** "Yes", "sure, go ahead", "generate options please": a reply that takes up the offer. */
const acceptsOffer = (text: string) =>
  /^\s*(yes|yeah|yep|sure|ok(ay)?|please|go ahead|do it)\b/i.test(text) || /\bgenerate\b.*\boptions?\b/i.test(text);
const flowTripId = (text: string) => /tripId "([^"]+)"/.exec(text)?.[1] ?? null;
/** "I wish it could show the weather.", "Feature request: dark mode": the wish, in the person's words. */
function featureWish(text: string): string | null {
  const t = text.trim();
  const wish = /\bi wish (?:it|the app|this app|you) could\s+(.+?)[\s.!?]*$/i.exec(t)?.[1] ?? /^(?:feature request|request a feature)\s*:\s*(.+?)[\s.!?]*$/i.exec(t)?.[1];
  return wish?.trim() || null;
}
/** How the draft ends; a yes only files when the answer before it asked this. */
const FILE_QUESTION = "Shall I file it?";

function modeOf(messages: AgentMessage[]): Mode {
  const users = messages.filter((m) => m.role === "user");
  for (let i = users.length - 1; i >= 0; i--) {
    const text = users[i]!.content;
    const isLast = i === users.length - 1;
    if (isInterview(text)) {
      const answers = users.slice(i + 1).map((m) => m.content);
      if (answers.length <= QUESTIONS.length) return { kind: "interview", tripId: flowTripId(text), answers };
      // The interview ends by offering to generate options: a yes straight
      // after it takes up that offer. Anything later is something else.
      const reply = answers[QUESTIONS.length]!;
      if (answers.length === QUESTIONS.length + 1 && acceptsOffer(reply)) return { kind: "generate", tripId: flowTripId(text) };
      return { kind: "other" };
    }
    if (isGenerate(text)) return isLast ? { kind: "generate", tripId: flowTripId(text) } : { kind: "other" };
    if (isMix(text)) {
      // Started with what to mix: this turn does it. Started without: the
      // first turn asks, and the very next message is the answer.
      const request = flowRequest(text);
      const answers = users.slice(i + 1).map((m) => m.content);
      const since = messages.indexOf(users[i]!);
      if (answers.length === 0) return { kind: "mix", tripId: flowTripId(text), request, since };
      if (!request && answers.length === 1) return { kind: "mix", tripId: flowTripId(text), request: answers[0]!, since };
      return { kind: "other" };
    }
    const wish = featureWish(text);
    if (wish) {
      if (isLast) return { kind: "feature", wish, file: false };
      // Filed only on a yes straight after the draft, never in the draft's own turn.
      const reply = users.slice(i + 1);
      const asked = assistantTextBefore(messages, messages.indexOf(users.at(-1)!)).includes(FILE_QUESTION);
      if (reply.length === 1 && acceptsOffer(reply[0]!.content) && asked) return { kind: "feature", wish, file: true };
      return { kind: "other" };
    }
    const comment = commentRequest(text);
    if (comment) return isLast ? { kind: "comment", ...comment } : { kind: "other" };
    const star = starRequest(text);
    if (star) return isLast ? { kind: "star", ...star } : { kind: "other" };
    const url = readUrl(text);
    if (url) return isLast ? { kind: "read", url } : { kind: "other" };
    const place = ideasPlace(text);
    if (place) return isLast ? { kind: "ideas", place } : { kind: "other" };
  }
  return { kind: "other" };
}

/** Tool results since the last user message, oldest first. */
function resultsThisTurn(messages: AgentMessage[]): ToolResultMessage[] {
  let i = messages.length - 1;
  while (i >= 0 && messages[i]!.role !== "user") i--;
  return messages.slice(i + 1).filter((m): m is ToolResultMessage => m.role === "tool");
}

function parsed<T>(result: ToolResultMessage | undefined): T | null {
  if (!result || result.isError) return null;
  try {
    return JSON.parse(result.content) as T;
  } catch {
    return null;
  }
}

function tripIdFrom(request: AssistantTurnRequest, fromFlow: string | null): string | null {
  if (fromFlow) return fromFlow;
  const line = request.systemTail?.split("\n").find((l) => l.startsWith(TRIP_ID_LABEL));
  return line ? line.slice(TRIP_ID_LABEL.length).trim() || null : null;
}

// Just the parts of the tool results the script reads.
interface TripResult {
  origin: { name: string } | null;
  totalNights: number | null;
  maxDriveHoursPerLeg: number | null;
  paceRules: string;
  itineraries: Array<{ id: string; name: string; chosen: boolean; stops: Array<{ placeName: string }> }>;
  places: Array<{ id: string; name: string; stars: number; usedInCount: number }>;
}
interface ItineraryResult {
  id: string;
  name: string;
  theme: string;
  stops: Array<{ id: string; placeName: string; nights: number }>;
  summary: {
    totalNights: number;
    totalDistanceKm: number | null;
    totalDurationMinutes: number | null;
    totalDrivingDistanceKm: number | null;
    totalDrivingMinutes: number | null;
    totalCrossingMinutes: number | null;
    crossingsCount: number | null;
    longestLeg: { index: number; durationMinutes: number; drivingMinutes: number | null } | null;
    legs: Array<{ index: number; fromName: string; toName: string }>;
  };
  violations: Array<{ severity: string; message: string }>;
}

const call = (name: string, args: unknown) => ({ name, args });
const NO_TRIP = "I do not know which trip you mean. Open a trip first, then ask again.";

/** An answer on one line without its closing full stop, to be put in a sentence. */
const sentence = (text: string) => text.replace(/\s+/g, " ").trim().replace(/[.\s]+$/, "");

function duration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? `${h} h ${String(m).padStart(2, "0")} min` : `${m} min`;
}

/**
 * Driving distance and time, the crossings apart from them, and the longest
 * leg by driving, as the tools gave them. A crossing is never driving.
 */
function driving(it: ItineraryResult): string {
  const s = it.summary;
  const crossings = s.crossingsCount ?? 0;
  const totals =
    s.totalDrivingDistanceKm !== null && s.totalDrivingMinutes !== null
      ? `${Math.round(s.totalDrivingDistanceKm)} km, ${duration(s.totalDrivingMinutes)} of driving in total` +
        (crossings > 0 && s.totalCrossingMinutes !== null
          ? `, plus ${duration(s.totalCrossingMinutes)} on ${crossings === 1 ? "1 crossing" : `${crossings} crossings`}`
          : "")
      : s.totalDistanceKm !== null && s.totalDurationMinutes !== null
        ? `${Math.round(s.totalDistanceKm)} km, ${duration(s.totalDurationMinutes)} in total (how much of it is ferry or shuttle train is unknown)`
        : "driving times unknown";
  const leg = s.longestLeg ? s.legs.find((l) => l.index === s.longestLeg?.index) : undefined;
  const longest =
    s.longestLeg && leg
      ? `; longest leg ${leg.fromName} to ${leg.toName}, ${duration(s.longestLeg.drivingMinutes ?? s.longestLeg.durationMinutes)}` +
        (s.longestLeg.drivingMinutes !== null ? " of driving" : "")
      : "";
  return totals + longest;
}

/** "A, B and C". */
const list = (items: string[]) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

/** The newest result of a tool anywhere after message `since` (earlier turns included). */
function lastResultSince(messages: AgentMessage[], since: number, name: string): ToolResultMessage | undefined {
  return messages
    .slice(since + 1)
    .filter((m): m is ToolResultMessage => m.role === "tool" && m.name === name)
    .at(-1);
}

/**
 * The mix's stops as copies of the sources' stops, read from get_itinerary
 * results; a place a source no longer has is left out. Nights are given
 * only where they differ from the source.
 */
function mixPicks(read: ToolResultMessage[]): Array<{ from: string; stop: { copyFromStopId: string; nights?: number } }> {
  const sources = new Map(
    read.flatMap((r) => {
      const it = parsed<ItineraryResult>(r);
      return it ? [[it.name, it] as const] : [];
    }),
  );
  return UK_DEMO_MIX.stops.flatMap((want) => {
    const source = sources.get(want.from)?.stops.find((s) => s.placeName === want.placeName);
    if (!source) return [];
    return [{ from: want.from, stop: { copyFromStopId: source.id, ...(source.nights !== want.nights ? { nights: want.nights } : {}) } }];
  });
}

/**
 * The demo itineraries as create_itinerary input, reusing the trip's places:
 * a place the trip already has goes by its placeId, a new one by name and
 * coordinates. A place has one description, so it is given once, where the
 * place first appears.
 */
function demoStops(trip: TripResult): Array<{ name: string; theme: string; stops: Array<Record<string, unknown>> }> {
  const existing = new Map((trip.places ?? []).map((p) => [p.name.toLowerCase(), p.id]));
  const described = new Set<string>();
  return UK_DEMO_ITINERARIES.map((it) => ({
    name: it.name,
    theme: it.theme,
    stops: it.stops.map((s) => {
      const placeId = existing.get(s.placeName.toLowerCase());
      if (placeId) return { placeId, nights: s.nights };
      const first = !described.has(s.placeName);
      described.add(s.placeName);
      return { placeName: s.placeName, lat: s.lat, lon: s.lon, nights: s.nights, ...(first ? { description: s.description } : {}) };
    }),
  }));
}

/** The trip's place a person named: the same name, else one that contains it (or the other way round). */
function findPlace(trip: TripResult | null, name: string): { id: string; name: string } | null {
  const places = trip?.places ?? [];
  const wanted = name.toLowerCase();
  return (
    places.find((p) => p.name.toLowerCase() === wanted) ??
    places.find((p) => p.name.toLowerCase().includes(wanted) || wanted.includes(p.name.toLowerCase())) ??
    null
  );
}

// --- The script ------------------------------------------------------------------

export function ukDemoScript(request: AssistantTurnRequest): ScriptedTurn {
  const mode = modeOf(request.messages);
  const results = resultsThisTurn(request.messages);
  const last = (name: string) => results.filter((r) => r.name === name).at(-1);
  const all = (name: string) => results.filter((r) => r.name === name);

  switch (mode.kind) {
    case "interview": {
      const tripId = tripIdFrom(request, mode.tripId);
      if (!tripId) return { text: NO_TRIP };
      const n = mode.answers.length;
      if (n === 0) {
        if (!last("get_trip")) return { toolCalls: [call("get_trip", { tripId })] };
        return { text: `Let's fill in the brief, one question at a time. ${QUESTIONS[0]}` };
      }
      if (n < QUESTIONS.length) return { text: QUESTIONS[n] };
      const saved = last("update_brief");
      if (!saved) {
        const [pace, drive, mustSee] = mode.answers.map(sentence);
        return {
          toolCalls: [
            call("update_brief", {
              tripId,
              brief: `A three-week road trip around Britain from home in Antwerp. Pace: ${pace}. Driving: ${drive}. Must-sees: ${mustSee}.`,
              origin: { name: "Antwerp", country: "BE" },
              transportMode: "car",
              totalNights: 21,
              maxDriveHoursPerLeg: 4.5,
              paceRules: pace ? `${pace}.` : "Two or three nights per stop, more in cities.",
              interests: ["coast walks", "castles", "old towns", "countryside"],
            }),
          ],
        };
      }
      const trip = parsed<{ trip: TripResult }>(saved)?.trip;
      if (!trip) return { text: "I could not save the brief. Please try again." };
      return {
        text:
          `Saved. You start and end in ${trip.origin?.name ?? "an unknown place"}, ${trip.totalNights} nights away, ` +
          `at most ${trip.maxDriveHoursPerLeg} hours of driving between stops, and the pace: ${sentence(trip.paceRules)}. ` +
          `Shall I generate a few itinerary options?`,
      };
    }

    case "generate": {
      const tripId = tripIdFrom(request, mode.tripId);
      if (!tripId) return { text: NO_TRIP };
      const tripResult = last("get_trip");
      if (!tripResult) return { toolCalls: [call("get_trip", { tripId })] };
      const created = all("create_itinerary");
      if (created.length === 0) {
        const trip = parsed<TripResult>(tripResult);
        if (!trip) return { text: "I could not read the trip. Please try again." };
        if (!trip.origin || !trip.totalNights) {
          return { text: "The brief has no origin or total nights yet. Shall we do the brief interview first?" };
        }
        return {
          text: "I'll make four different loops.",
          toolCalls: demoStops(trip).map((it) => call("create_itinerary", { tripId, ...it })),
        };
      }
      const checked = all("get_itinerary");
      if (checked.length === 0) {
        const ids = created.flatMap((r) => {
          const id = parsed<{ itinerary: { id: string } }>(r)?.itinerary.id;
          return id ? [id] : [];
        });
        if (ids.length === 0) return { text: "Creating the itineraries did not work. Please try again." };
        return { toolCalls: ids.map((itineraryId) => call("get_itinerary", { itineraryId })) };
      }
      const options = checked.flatMap((r) => {
        const it = parsed<ItineraryResult>(r);
        return it ? [it] : [];
      });
      const blocks = options.map((it) => {
        const s = it.summary;
        const stops = it.stops.map((st) => `${st.placeName} ${st.nights}`).join(", ");
        const errors = it.violations.filter((v) => v.severity === "error");
        const problems = errors.length ? ` Still to fix: ${errors.map((v) => v.message).join(" ")}` : "";
        return `**${it.name}**: ${it.theme}\n${stops} (${s.totalNights} nights). ${driving(it)}.${problems}`;
      });
      const used = new Set(options.flatMap((it) => it.stops.map((s) => s.placeName.toLowerCase())));
      const starredLeftOut = (parsed<TripResult>(tripResult)?.places ?? [])
        .filter((p) => p.stars > 0 && !used.has(p.name.toLowerCase()))
        .map((p) => p.name);
      const leftOut = starredLeftOut.length
        ? `\n\nI left out ${list(starredLeftOut)}, which you starred: ${starredLeftOut.length === 1 ? "it does" : "they do"} not fit these four loops within the drive limit.`
        : "";
      return {
        text:
          `Here are ${options.length} options, all from Antwerp and back:\n\n${blocks.join("\n\n")}${leftOut}\n\n` +
          "Southern Coasts and the Slow Heart of England are the calm ones; Grand North covers the most ground. Which one would you like to look at more closely, or choose?",
      };
    }

    case "mix": {
      const tripId = tripIdFrom(request, mode.tripId);
      if (!tripId) return { text: NO_TRIP };
      // The trip may have been read in the turn that asked the question.
      const tripResult = last("get_trip") ?? lastResultSince(request.messages, mode.since, "get_trip");
      if (!tripResult) return { toolCalls: [call("get_trip", { tripId })] };
      const trip = parsed<TripResult>(tripResult);
      if (!trip) return { text: "I could not read the trip. Please try again." };
      const names = trip.itineraries.map((it) => it.name);
      if (names.length < 2) return { text: "There are not two itineraries to mix yet. Shall I generate some options first?" };
      if (!mode.request) {
        return {
          text: `Which two shall I mix, and what would you like from each? You have ${list(names)}. For example: "the coast from Southern Coasts and Wales from Wales and the Marches".`,
        };
      }

      const asked = mode.request.toLowerCase();
      const named = trip.itineraries.filter((it) => asked.includes(it.name.toLowerCase()));
      if (named.length < 2) {
        return { text: `I could not tell which two to mix. Start Mix options again and name two of ${list(names)}.` };
      }
      const sources = UK_DEMO_MIX.sources.map((name) => named.find((it) => it.name === name));
      if (named.length > 2 || sources.some((s) => !s)) {
        return { text: `This demo assistant can only mix ${list([...UK_DEMO_MIX.sources])}. With a real model you can mix any of them.` };
      }

      const read = all("get_itinerary");
      if (read.length === 0) return { toolCalls: sources.map((s) => call("get_itinerary", { itineraryId: s!.id })) };
      const picks = mixPicks(read);
      const created = last("create_itinerary");
      if (!created) {
        if (picks.length === 0) return { text: "I found none of the stops I wanted to take from those two. Please try again." };
        return {
          text: `I'll take the coast from ${UK_DEMO_MIX.sources[0]} and Wales from ${UK_DEMO_MIX.sources[1]}.`,
          toolCalls: [
            call("create_itinerary", {
              tripId,
              name: UK_DEMO_MIX.name,
              theme: UK_DEMO_MIX.theme,
              stops: picks.map((p) => p.stop),
            }),
          ],
        };
      }
      const made = parsed<{ itinerary: ItineraryResult }>(created)?.itinerary;
      if (!made) return { text: "Creating the mixed itinerary did not work. Please try again." };
      const from = (source: string) =>
        made.stops
          .filter((_, i) => picks[i]?.from === source)
          .map((s) => `${s.placeName} ${s.nights}`)
          .join(", ");
      const errors = made.violations.filter((v) => v.severity === "error");
      return {
        text:
          `I made **${made.name}** as a new option; ${list([...UK_DEMO_MIX.sources])} are unchanged.\n\n` +
          UK_DEMO_MIX.sources.map((source) => `From ${source}: ${from(source)}.`).join("\n\n") +
          `\n\n${made.summary.totalNights} nights. ${driving(made)}.` +
          (errors.length ? ` Still to fix: ${errors.map((v) => v.message).join(" ")}` : "") +
          "\n\nShall I choose it?",
      };
    }

    case "ideas": {
      const tripId = tripIdFrom(request, null);
      if (!tripId) return { text: NO_TRIP };
      const tripResult = last("get_trip");
      if (!tripResult) return { toolCalls: [call("get_trip", { tripId })] };
      const target = findPlace(parsed<TripResult>(tripResult), mode.place);
      if (!target) return { text: `This trip has no place called ${mode.place} yet.` };

      // The search tool a tool server offers: the fixture's own name first, else any that searches the web.
      const search = toolNamed(request, (n) => n === "web_search") ?? toolNamed(request, (n) => n.includes("web_search"));
      if (!search) return { text: `No web search tool is available right now, so I cannot look up ideas for ${target.name}.` };
      const searchResult = last(search.name);
      if (!searchResult) {
        const args: Record<string, unknown> = { query: `${target.name} things to do` };
        if (hasProperty(search, "limit")) args.limit = 5;
        return { toolCalls: [call(search.name, args)] };
      }
      const found = searchResults(searchResult);
      // A page reader, when the server has one: read the first result before writing ideas from it.
      const reader = toolNamed(request, (n) => n.includes("url_read"));
      if (reader && found.length > 0 && !last(reader.name)) return { toolCalls: [call(reader.name, { url: found[0]!.url })] };
      const added = all("add_idea");
      if (added.length === 0) {
        const picks = found.slice(0, 2);
        if (picks.length === 0) return { text: `I found nothing useful for ${target.name}.` };
        const bookIndex = Math.max(0, picks.findIndex((r) => /\bbook/i.test(r.snippet)));
        return {
          toolCalls: picks.map((r, i) =>
            call("add_idea", {
              placeId: target.id,
              title: r.title.split(/\s+[–|-]\s+/)[0]!.trim(),
              note: r.snippet,
              link: r.url,
              bookAhead: i === bookIndex,
            }),
          ),
        };
      }
      const titles = added.flatMap((r) => {
        const args = assistantArgs(request.messages, r.toolCallId) as { title?: string; bookAhead?: boolean } | null;
        if (r.isError || !args?.title) return [];
        return [`${args.title}${args.bookAhead ? " (book ahead)" : ""}`];
      });
      if (titles.length === 0) return { text: "Adding the ideas did not work. Please try again." };
      return {
        text: `I added ${titles.length === 2 ? "two ideas" : "an idea"} to ${target.name}, in every itinerary that goes there: ${titles.join(" and ")}. Each links to its source.`,
      };
    }

    case "read": {
      const reader = toolNamed(request, (n) => n.includes("url_read"));
      if (!reader) return { text: "No tool to read web pages is available right now." };
      const read = last(reader.name);
      if (!read) return { toolCalls: [call(reader.name, { url: mode.url })] };
      if (read.isError) return { text: "I could not read that page." };
      const page = outsideText(read);
      return { text: page ? `The page says: ${page.replace(/\s+/g, " ").trim().slice(0, 300)}` : "That page has no text I can read." };
    }

    case "star": {
      const tripId = tripIdFrom(request, null);
      if (!tripId) return { text: NO_TRIP };
      const tripResult = last("get_trip");
      if (!tripResult) return { toolCalls: [call("get_trip", { tripId })] };
      const target = findPlace(parsed<TripResult>(tripResult), mode.place);
      if (!target) return { text: `This trip has no place called ${mode.place} yet.` };
      const updated = last("update_place");
      if (!updated) return { toolCalls: [call("update_place", { placeId: target.id, stars: mode.stars })] };
      if (updated.isError) return { text: `I could not change the stars of ${target.name}. Please try again.` };
      return {
        text:
          mode.stars > 0
            ? `Gave ${target.name} ${mode.stars} star${mode.stars === 1 ? "" : "s"} (${STAR_WORDS[mode.stars]}).`
            : `${target.name} has no stars any more.`,
      };
    }

    case "comment": {
      const tripId = tripIdFrom(request, null);
      if (!tripId) return { text: NO_TRIP };
      const tripResult = last("get_trip");
      if (!tripResult) return { toolCalls: [call("get_trip", { tripId })] };
      const target = findPlace(parsed<TripResult>(tripResult), mode.place);
      if (!target) return { text: `This trip has no place called ${mode.place} yet.` };
      const added = last("add_place_comment");
      if (!added) return { toolCalls: [call("add_place_comment", { placeId: target.id, text: mode.text })] };
      if (added.isError) return { text: `I could not add the comment to ${target.name}. Please try again.` };
      return { text: `I added your comment to ${target.name}.` };
    }

    case "feature":
      return featureTurn(request, mode, last);

    case "other":
      return {
        text: 'This is the scripted demo assistant. Try the brief interview, generating or mixing options, "ideas for Bath", "star Bath", "comment on Bath: …" or "read" and a web address.',
      };
  }
}

// --- Feature requests (decision 54) ------------------------------------------------

/** The draft the script writes from a wish: generic, the wish only, ending with who asked. */
export function featureDraft(wish: string, requester: string): { title: string; body: string } {
  const plain = sentence(wish);
  const title = `${plain.charAt(0).toUpperCase()}${plain.slice(1)}`.slice(0, 80);
  return {
    title,
    body: `It would help to be able to ${plain} in the app, so it does not have to be kept somewhere else.\n\nRequested through the app by ${requester}`,
  };
}

/** The words a search for the same wish uses: its longer words, at most four. */
const wishTerms = (wish: string) =>
  wish
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 4)
    .slice(0, 4);

function featureTurn(
  request: AssistantTurnRequest,
  mode: Extract<Mode, { kind: "feature" }>,
  last: (name: string) => ToolResultMessage | undefined,
): ScriptedTurn {
  const repo = featureRequestRepoIn(request.system);
  const create = toolNamed(request, isIssueCreateTool);
  // No section in the prompt (no repository set, or no tool to create issues): answered as before.
  if (!repo || !create) return { text: `This app cannot ${sentence(mode.wish)}.` };
  const requester = requesterIn(request) ?? "Someone";
  const draft = featureDraft(mode.wish, requester);

  if (mode.file) {
    const filed = last(create.name);
    if (!filed) {
      const args: Record<string, unknown> = { owner: repo.owner, repo: repo.repo, title: draft.title, body: draft.body };
      if (hasProperty(create, "method")) args.method = "create";
      if (hasProperty(create, "labels")) args.labels = ["from-app"];
      return { toolCalls: [call(create.name, args)] };
    }
    if (filed.isError) return { text: "I could not file the feature request. Please try again later." };
    const url = issueUrl(outsideContent(filed));
    return { text: url ? `Filed: ${url}` : "I filed the feature request, but the tool gave no link." };
  }

  const search = toolNamed(request, isIssueSearchTool);
  const found = search ? last(search.name) : undefined;
  if (search && !found) {
    const query = `repo:${repo.owner}/${repo.repo} is:issue is:open ${wishTerms(mode.wish).join(" ")}`.trim();
    return { toolCalls: [call(search.name, { query })] };
  }
  const existing = found && !found.isError ? issueHits(outsideContent(found))[0] : undefined;
  if (existing) {
    return { text: `This app cannot ${sentence(mode.wish)} yet, but someone already asked for it: ${existing.title}, ${existing.url}. I will not file it twice.` };
  }
  return {
    text:
      `This app cannot ${sentence(mode.wish)} yet. I can file a feature request in ${repo.owner}/${repo.repo}. Here is the draft:\n\n` +
      `**${draft.title}**\n\n${draft.body}\n\n${FILE_QUESTION}`,
  };
}

function requesterIn(request: AssistantTurnRequest): string | null {
  const line = request.systemTail?.split("\n").find((l) => l.startsWith(REQUESTER_LABEL));
  return line ? line.slice(REQUESTER_LABEL.length).trim().replace(/^"|"$/g, "") || null : null;
}

/** An issue's link from a tool's answer: `html_url`, else `url` (JSON, or JSON text). */
function issueUrl(content: unknown): string | null {
  const data = jsonOf(content) as { html_url?: unknown; url?: unknown } | null;
  const url = data?.html_url ?? data?.url;
  return isHttp(url) ? url : null;
}

/** Issues from a search or list answer: `{ items: [...] }` or a plain list. */
function issueHits(content: unknown): Array<{ title: string; url: string }> {
  const data = jsonOf(content);
  const items = Array.isArray(data) ? data : (data as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return [];
  return items.flatMap((item) => {
    const i = item as { title?: unknown; html_url?: unknown; url?: unknown };
    const url = isHttp(i.html_url) ? i.html_url : isHttp(i.url) ? i.url : null;
    return url ? [{ title: String(i.title ?? url), url }] : [];
  });
}

function jsonOf(content: unknown): unknown {
  if (typeof content !== "string") return content;
  try {
    return JSON.parse(content);
  } catch {
    return null;
  }
}

/** The assistant's words between the user message before `index` and it. */
function assistantTextBefore(messages: AgentMessage[], index: number): string {
  let i = index - 1;
  const texts: string[] = [];
  while (i >= 0 && messages[i]!.role !== "user") {
    const m = messages[i]!;
    if (m.role === "assistant") texts.unshift(m.text);
    i--;
  }
  return texts.join("\n");
}

// --- Tools from tool servers ----------------------------------------------------

/** A tool offered in this turn whose name fits. */
function toolNamed(request: AssistantTurnRequest, fits: (name: string) => boolean): ToolSpec | undefined {
  return request.tools.find((t) => fits(t.name));
}

function hasProperty(tool: ToolSpec, name: string): boolean {
  const properties = (tool.inputSchema as { properties?: Record<string, unknown> }).properties;
  return !!properties && Object.hasOwn(properties, name);
}

/** What a tool server returned: the `content` inside the outside-text wrapper. */
function outsideContent(result: ToolResultMessage): unknown {
  return parsed<{ content?: unknown }>(result)?.content ?? null;
}

/** A tool server's result as plain text. */
function outsideText(result: ToolResultMessage): string {
  const content = outsideContent(result);
  return typeof content === "string" ? content : content === null ? "" : JSON.stringify(content);
}

type SearchHit = { title: string; url: string; snippet: string };

const isHttp = (url: unknown): url is string => typeof url === "string" && /^https?:\/\//.test(url);

/**
 * Search results from a tool server's answer: `{ results: [...] }` (the
 * fixture server, structured or as JSON text), or plain text in blocks of
 * "Title: … / Description: … / URL: …" lines (common web search MCP servers).
 */
function searchResults(result: ToolResultMessage): SearchHit[] {
  const content = outsideContent(result);
  let data: unknown = content;
  if (typeof content === "string") {
    try {
      data = JSON.parse(content);
    } catch {
      data = content;
    }
  }
  const list = (data as { results?: unknown } | null)?.results;
  if (Array.isArray(list)) {
    return list.flatMap((r) => {
      const hit = r as Partial<SearchHit>;
      return isHttp(hit.url) ? [{ title: String(hit.title ?? hit.url), url: hit.url, snippet: String(hit.snippet ?? "") }] : [];
    });
  }
  if (typeof data !== "string") return [];
  return data.split(/\n\s*\n/).flatMap((block) => {
    const field = (name: string) => new RegExp(`^${name}:[ \\t]*(.+)$`, "im").exec(block)?.[1]?.trim();
    const url = field("URL");
    if (!isHttp(url)) return [];
    return [{ title: field("Title") ?? url, url, snippet: field("Description") ?? "" }];
  });
}

/** The arguments the assistant gave for a tool call. */
function assistantArgs(messages: AgentMessage[], toolCallId: string): unknown {
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    const found = m.toolCalls.find((c) => c.id === toolCallId);
    if (found) return found.args;
  }
  return null;
}
