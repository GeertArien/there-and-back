# Plan and decisions

The lead's working record: the plan, the architecture contracts the
implementers build against, and every decision taken on the owner's behalf.
Newest decisions are appended to the log at the bottom.

## Plan

**Stage 1 — core, API, MCP (no UI)**

1. Scaffold: monorepo skeleton copied from clock-compass, health route, auth,
   Dockerfile, compose, CI and release workflows, contract type files.
2. In parallel, on the scaffold:
   - core domain: schema, repositories, trip/itinerary/stop/idea services,
     change log + undo, summary, validation, the tool registry, the flows;
   - geo: geocoding and routing providers, leg cache, fixtures;
   - adapters: REST routes + OpenAPI generated from the tool registry, MCP
     server (stdio and `/api/mcp`) with tools and prompts.
3. Integrate, verify with a real MCP client against the UK brief, README,
   `docs/testing-stage-1.md`.

**Stage 2 — web app and assistant**

4. AI provider interface + tool-calling loop + `web_search` (SearXNG) in core;
   chat route and SSE events in the server. (Search later moved to tool
   servers, decision 53.)
5. Web app: Route view (trip page, compare, mix, stop detail), chat panel,
   live updates.
6. Playwright flow in CI, README, `docs/testing-stage-2.md`.

## Architecture

```
apps/
  server/   Fastify: REST (from the tool registry), /api/mcp, /api/events (SSE),
            /api/chat, serves the built web app
  web/      React + Vite + Tailwind v4 + shadcn/ui, TanStack Query (stage 2)
packages/
  core/     Prisma schema, repositories, services, geo, tools, flows, AI, tool servers
  mcp/      Thin MCP adapter over core's tool registry and flows
```

Rules carried over from clock-compass: repositories are the only code that
touches Prisma; services depend on repository interfaces; routes and the MCP
adapter hold no business logic; derived values are never stored; all config is
env; tests for services and API.

### Data model

| Entity | Fields |
| --- | --- |
| Trip | id, title, brief (text), startDate? (plain date, UTC midnight), originName?, originLat?, originLon?, transportMode (`car` \| `bicycle`), totalNights?, maxDriveHoursPerLeg?, paceRules (text), interests (JSON string[]), constraints (JSON string[]) |
| Itinerary | id, tripId, name, theme, chosen, copiedFromId? (plain column, no FK), createdBy (`person` \| `ai`), position |
| Place | id, tripId, name, lat, lon, description (text), stars (0–3), region, country, regionSource (`""` \| `lookup` \| `manual`), coverImageUrl?, hiddenImageUrls (JSON text, string[]), createdAt, updatedAt (decisions 48, 55) |
| PlaceComment | id, placeId, authorKind (`person` \| `ai`), authorLabel, text, createdAt, updatedAt |
| Stop | id, itineraryId, placeId (FK, no delete while used), nights (≥ 1), position |
| Connection | id, itineraryId, position, fromPlaceId, toPlaceId (FKs, no delete while used), mode (`ferry` \| `car_train` \| `flight` \| `train` \| `coach` \| `other`), name, durationMinutes? (entered), nightsOnBoard (≥ 0), link?, note (decision 59) |
| Idea | id, placeId, title, note, link?, kind (`see` \| `eat` \| `do` \| `transport` \| `other`, decision 58), bookAhead, position |
| LegCache | profile + rounded coordinate pair (unique), distanceMeters, durationSeconds, geometry?, provider, fetchedAt, crossings? (JSON), detail |
| PlaceImageCache | provider + nameKey + lat + lon rounded to 3 decimals (unique), version, images (JSON, PlaceImage[]; [] = none found), fetchedAt (decision 56) |
| Change | id, seq (autoincrement), tripId, actorKind, actorLabel, actorUserId? (sign-in mode), action, summary, before (JSON), after (JSON), undoneAt? |
| User | id, issuer + subject (unique), username (unique), displayName, email?, isAdmin, createdAt, lastSeenAt (decision 51) |
| TripMember | id, tripId, userId (unique together), role (`owner` \| `member`), createdAt |
| AccessToken | id, userId, name, tokenHash (sha256, unique), createdAt, lastUsedAt? |
| Session | id (sha256 of the cookie value), userId, createdAt, expiresAt |
| Conversation | id, tripId (cascade), title, subjectType (`trip` \| `itinerary` \| `place`), subjectId? (no FK), subjectName (last known), createdByKind, createdByLabel, createdByUserId?, createdAt, updatedAt, lastMessageAt (decision 58) |
| ConversationMessage | id, conversationId (cascade), seq (unique per conversation), role (`user` \| `assistant` \| `summary`), status (`done` \| `running` \| `interrupted` \| `failed`), authorKind, authorLabel, authorUserId?, text, flow?, context? (JSON), model (JSON, the provider-neutral messages), parts (JSON, what is shown), doneReason?, error?, chars, createdAt, updatedAt |

- IDs are cuid strings and never change: moving a stop (also between
  itineraries) updates `itineraryId`/`position` on the same row.
- Coordinates are rounded to 5 decimals on write.
- A stop is a place with a number of nights at a position: its name,
  coordinates, description, stars, region, pictures, ideas and comments are its place's, shared
  by every itinerary that uses the place. A place stays when no itinerary
  uses it any more, and can only be deleted then. The same place may appear
  more than once in one itinerary. See decision 48.
- The origin is **implicit**: stops are the overnight stops only; the route is
  always origin → stop 1 → … → stop N → origin. See decision 3.
- A chosen connection (a ferry, car train, flight, train or coach the people
  picked) sits in the same order as the stops: stops and connections share
  one `position` sequence, 0..n-1 over both. Its two ends are places of the
  trip. Its duration is the one figure entered rather than derived, since
  no routing service can route it (decision 59).
- Dates are derived: the first item starts on trip.startDate; a stop's
  departure = arrival + nights, a connection's arrival = departure +
  nightsOnBoard; and so on. Nothing date-like is stored.
- Users, members, tokens and sessions are only used in sign-in mode
  (decision 51). A trip without members is from single-user mode; the
  first user to sign in becomes its owner.
- Conversations are not trip data: they are not in the change log, not in
  snapshots and not undoable; they go with their trip (decision 58).

### Geo contracts (`packages/core/src/geo/types.ts`)

```ts
export interface LatLon { lat: number; lon: number }
export type RouteProfile = "driving" | "cycling";
export interface Place {
  name: string; label: string; lat: number; lon: number;
  country?: string;      // ISO code, e.g. "GB"
  region?: string;       // decision 56: e.g. "Wales", "Auvergne-Rhône-Alpes"
  countryName?: string;  // e.g. "United Kingdom"
}
export interface Geocoder {
  readonly id: string;
  /** Best matches first; an empty array when nothing matches. */
  search(query: string, options?: { limit?: number; country?: string }): Promise<Place[]>;
  /** The town or area at a point, in English; null when there is none (the sea). */
  reverse(lat: number, lon: number): Promise<Place | null>;
}
export interface Crossing {            // a car ferry or car shuttle train (decision 47)
  kind: "ferry" | "train";
  distanceMeters: number;
  durationSeconds: number;
  name?: string;
}
export interface RouteResult {
  distanceMeters: number;             // the whole leg, crossings included
  durationSeconds: number;
  /** Encoded polyline, precision 5; null when the provider gives none. */
  geometry: string | null;
  /** In route order. [] = all driving; null = the provider could not tell. */
  crossings: Crossing[] | null;
}
export interface RoutingProvider {
  readonly id: string;
  /** null = the provider answered that no route exists. Throws on failure. */
  route(from: LatLon, to: LatLon, profile: RouteProfile): Promise<RouteResult | null>;
}
/** Legs between consecutive points, from the cache or the provider. */
export interface LegService {
  legs(points: LatLon[], profile: RouteProfile): Promise<(RouteResult | null)[]>;
}
/** No provider configured, or the provider cannot be reached. */
export class GeoUnavailableError extends Error {}
```

Providers: `openrouteservice` (routing + geocoding, API key), `osrm` (routing,
base URL), `nominatim` (geocoding, base URL), `fixture` (recorded answers, for
tests and CI). Chosen with env; see decision 5.

### Pictures (`packages/core/src/images/types.ts`, decision 56)

```ts
export interface PlaceImageQuery { name: string; lat: number; lon: number; country?: string }
export interface PlaceImage {
  url: string;          // large (about 1280 px wide)
  thumbUrl: string;     // about 330 px wide
  width: number; height: number;   // of url
  title: string;
  credit: string;       // the author, plain text
  license: string;      // e.g. "CC BY-SA 4.0"
  licenseUrl: string | null;
  sourcePageUrl: string;           // the file page: attribution and the full licence
}
export interface PlaceImageProvider {
  readonly id: string;             // "wikimedia" | "fixture"
  readonly version: number;        // bump when answers change shape or quality
  /** Up to 6 photos, best first; [] = none. Throws ImagesUnavailableError on failure. */
  find(q: PlaceImageQuery): Promise<PlaceImage[]>;
}
export class ImagesUnavailableError extends Error {}
```

Providers: `wikimedia` (Wikipedia and Commons, public API), `fixture`
(generated data URLs, for tests and CI), `none`. Chosen with
`IMAGES_PROVIDER`; by default they follow the geocoder.

### Tool contracts (`packages/core/src/tools/types.ts`)

```ts
export interface Actor {
  kind: "person" | "ai";
  label: string;
  /** Sign-in mode (decision 51): the user acting; access is checked for them. */
  userId?: string;
}
export interface ToolContext {
  services: Services;
  actor: Actor;
  /** Told about unexpected errors before the generic `internal` outcome; adapters log. */
  onError?: (tool: string, error: unknown) => void;
}
export interface ToolDef {
  name: string;                 // snake_case, the MCP tool name
  title: string;
  description: string;          // written for an LLM
  input: z.ZodObject<z.ZodRawShape>;
  mutates: boolean;
  /** REST binding. `:params` in the path are input keys. */
  rest: { method: "GET" | "POST" | "PATCH" | "DELETE"; path: string };
  run(ctx: ToolContext, input: unknown): Promise<unknown>;
}
export type ToolErrorCode = "invalid_input" | "not_found" | "forbidden" | "conflict" | "unavailable" | "internal";
export type ToolOutcome =
  | { ok: true; result: unknown }
  | { ok: false; error: { code: ToolErrorCode; message: string; details?: unknown } };
export function runTool(tools: ToolDef[], name: string, rawInput: unknown, ctx: ToolContext): Promise<ToolOutcome>;
```

One registry (`TOOLS`) is the whole API surface. REST registers one route per
tool from `rest`, with the OpenAPI schema generated from `input`; MCP registers
one tool per entry; the in-app assistant passes the same entries to the model.

When the actor has a `userId`, `runTool` checks access before the tool runs:
every id in the input under a known key (`tripId`, `itineraryId`,
`toItineraryId`, `stopId`, `copyFromStopId`, `afterStopId`,
`beforeStopId`, `connectionId`, `placeId`, `ideaId`, `commentId`,
`changeId`, also nested) must belong to a trip the user is a
member of, or the call answers `not_found` with the same message as an id
that does not exist. A new tool with a new kind of id adds its key to
`REF_KEYS` in `services/access-service.ts`. `forbidden` (REST 403) is only
for a member asking for something only the owner may do.

| Tool | REST |
| --- | --- |
| list_trips | GET /trips |
| create_trip | POST /trips |
| get_trip | GET /trips/:tripId |
| update_brief | PATCH /trips/:tripId |
| list_itineraries | GET /trips/:tripId/itineraries |
| create_itinerary | POST /trips/:tripId/itineraries |
| get_itinerary | GET /itineraries/:itineraryId |
| update_itinerary | PATCH /itineraries/:itineraryId |
| copy_itinerary | POST /itineraries/:itineraryId/copy |
| choose_itinerary | POST /itineraries/:itineraryId/choose |
| delete_itinerary | DELETE /itineraries/:itineraryId |
| add_stop | POST /itineraries/:itineraryId/stops |
| update_stop | PATCH /stops/:stopId |
| move_stop | POST /stops/:stopId/move |
| remove_stop | DELETE /stops/:stopId |
| add_connection | POST /itineraries/:itineraryId/connections |
| update_connection | PATCH /connections/:connectionId |
| move_connection | POST /connections/:connectionId/move |
| remove_connection | DELETE /connections/:connectionId |
| list_places | GET /trips/:tripId/places |
| create_place | POST /trips/:tripId/places |
| get_place | GET /places/:placeId |
| update_place | PATCH /places/:placeId |
| delete_place | DELETE /places/:placeId |
| refresh_place_images | POST /places/:placeId/images/refresh |
| add_place_comment | POST /places/:placeId/comments |
| update_place_comment | PATCH /comments/:commentId |
| remove_place_comment | DELETE /comments/:commentId |
| add_idea | POST /ideas (`placeId` or `stopId` in the body) |
| update_idea | PATCH /ideas/:ideaId |
| remove_idea | DELETE /ideas/:ideaId |
| list_changes | GET /trips/:tripId/changes |
| undo_last_change | POST /trips/:tripId/undo |
| find_place | GET /geocode |
| list_trip_members | GET /trips/:tripId/members |
| share_trip | POST /trips/:tripId/members |
| unshare_trip | DELETE /trips/:tripId/members/:userId |
| leave_trip | POST /trips/:tripId/leave |
| list_users | GET /users |

`list_trips` and `get_trip` add `role` (`owner` \| `member`, null in
single-user mode) and `members: Array<{ userId, username, displayName, role }>`
(empty in single-user mode). The five sharing tools answer `unavailable` in
single-user mode. Both also add `cover`: up to 4 `PlaceImageRef` (see Places),
from the chosen itinerary's places in route order, else the places with stars,
else any.

A stop's place, in `create_itinerary.stops[]`, `add_stop` and `update_stop`,
is exactly one of `placeId` (a place of the trip), `placeName` (with
optional `lat`, `lon`, `country`: found or created, see decision 48) or
`copyFromStopId` (that stop's place; its nights by default). `description`
is only used when the place is created. `create_itinerary.stops[].ideas` are
added to the place, leaving out ideas it already has (same title ignoring
case, same link).

Connections (decision 59). Each end (`from`, `to`) is exactly one of
`placeId` or `placeName` (with optional `lat`, `lon`, `country`), found or
created like a stop's place; the two ends must be different places.

```ts
add_connection    { itineraryId, from, to, mode, name,
                    durationMinutes?: number | null,   // whole minutes, 0–5760; from the timetable
                    nightsOnBoard?: number,            // 0–14, default 0
                    link?: string | null, note?: string,
                    position?: number, afterStopId?: string, beforeStopId?: string }  // at most one; default: the end
                  → { changeId, connectionId, itinerary }
update_connection { connectionId, from?, to?, mode?, name?, durationMinutes?, nightsOnBoard?, link?, note? }
                  → { changeId, itinerary }
move_connection   { connectionId, position? | afterStopId? | beforeStopId? }   // exactly one
                  → { changeId, itinerary }
remove_connection { connectionId } → { changeId, itinerary }
```

`position` everywhere (`add_stop`, `move_stop`, `add_connection`,
`move_connection`) counts stops and connections together, 0-based.
`add_stop` without a position goes right after the last stop, so before a
connection home. `create_itinerary` takes `connections[]` of the same
fields plus `beforeStopIndex` (the 0-based index in its `stops` of the stop
it comes before; `stops.length`, the default, is after the last stop);
several before one stop keep their order. `copy_itinerary` copies the
connections; deleting an itinerary deletes them.

### Summary, legs, validation

`get_itinerary` returns the itinerary, its stops, plus a summary and
violations. A stop:

```ts
{ id, itineraryId, placeId, nights, position,
  placeName, lat, lon, description, stars, starred, region, country,
  commentsCount, image: ImageRef | null, imagesPending,      // from its place
  reason,                                // deprecated: the same text as description
  arrivalDate: string | null, departureDate: string | null,   // with a start date
  ideas: Array<{ id, title, note, link, bookAhead, position }> }  // the place's
```

The itinerary adds `images: PlaceImageRef[]`: each place's cover once, in
route order. A compact itinerary (`list_itineraries`, `get_trip`) adds
`images`: the first 3 of those, and `connections: Array<{ connectionId,
position, mode, name, fromName, toName, nightsOnBoard }>`; its
`totalNights` includes nights on board.

The itinerary also has `connections` (route order) and `items` (stops and
connections in route order, `{ type: "stop" | "connection", id, position }`,
what a client renders one after the other). A connection:

```ts
{ id, itineraryId, position, mode, carriesCar,      // ferry and car_train carry the car
  name, fromPlaceId, fromName, fromLat, fromLon, toPlaceId, toName, toLat, toLon,
  durationMinutes: number | null, durationSource: "entered",
  distanceKm, distanceApproximate: true,             // great-circle between the ends
  nightsOnBoard, link, note,
  departureDate: string | null, arrivalDate: string | null,
  legIndex }                                          // its leg in summary.legs
```

Mutations of an itinerary answer `{ changeId, itinerary, notices? }`;
`notices` (sentences) is there only when a place was reused in a way worth
saying, such as a description that was not applied.

```ts
summary: {
  totalNights: number;                    // nights at stops + nights on board
  nightsOnBoard: number;
  endDate: string | null;                 // the day back at the origin
  legs: Array<{ index: number; type: "road" | "connection";
                fromStopId: string | null; toStopId: string | null;     // null = the origin or a connection end
                fromConnectionId: string | null; toConnectionId: string | null;
                fromPlaceId: string | null; toPlaceId: string | null;   // null = the origin
                fromName: string; toName: string;
                distanceKm: number | null; durationMinutes: number | null;   // door to door
                crossings: Array<{ kind: "ferry" | "train"; name: string | null;
                                   distanceKm: number; durationMinutes: number }> | null;
                drivingDistanceKm: number | null; drivingMinutes: number | null;
                geometry: string | null;
                connection: null | { connectionId; mode; name; carriesCar;
                  durationSeconds: number | null; durationSource: "entered";
                  distanceMeters: number; distanceSource: "great-circle";
                  nightsOnBoard; link } }>;
  totalDistanceKm: number | null;         // everything, connections included
  totalDurationMinutes: number | null;    // null while a connection has no duration
  distanceApproximate: boolean;           // true when it includes a connection's great-circle distance
  totalDrivingDistanceKm: number | null;  // road legs only: driving + crossings = the road legs' totals
  totalDrivingMinutes: number | null;
  totalCrossingDistanceKm: number | null;
  totalCrossingMinutes: number | null;
  crossingsCount: number | null;          // found by routing inside road legs; never a chosen connection
  connectionsCount: number;
  totalConnectionMinutes: number | null;  // as entered; null while one is not known
  totalConnectionDistanceKm: number;      // approximate
  drivingDays: DrivingDay[];              // decision 59
  longestDrive: DrivingDay | null;
  longestLeg: { index: number; durationMinutes: number; drivingMinutes: number | null } | null;  // deprecated
  // In route order. A place that is in the route twice lists its ideas once, at its first stop.
  bookAhead: Array<
    | { type: "idea"; stopId: string; placeId: string; placeName: string; ideaId: string; title: string; link: string | null }
    | { type: "connection"; connectionId: string; mode: string; title: string; fromName: string; toName: string;
        link: string | null; departureDate: string | null }>;
}
interface DrivingDay {
  legIndexes: number[];      // every leg of the day, daytime connections included
  roadLegIndexes: number[];  // its road legs that have a route
  fromName: string; toName: string;
  drivingMinutes: number | null;    // null when a road leg's crossings are unknown
  measuredMinutes: number;          // what is compared with the limit
  durationMinutes: number;          // the road legs door to door
  crossingMinutes: number | null;
  connectionMinutes: number;        // daytime connections in between
  crossingsKnown: boolean;
}
violations: Array<{
  code: string;            // nights_total_mismatch | leg_too_long | leg_unroutable |
                           // origin_missing | total_nights_missing | no_stops | routing_unavailable |
                           // connection_duration_missing
  severity: "error" | "warning";
  message: string;         // one sentence an LLM can act on
  stopId?: string; legIndex?: number; connectionId?: string;
  details?: Record<string, unknown>;   // e.g. { expected: 21, actual: 19 }
}>
```

**Legs** (decision 59) go along the route: origin → items → origin. A stop
is reached by a road leg. A connection is one leg of `type: "connection"`,
with a road leg to its departure point before it and a road leg from its
arrival point after it. A road leg next to a connection whose ends are the
same place or the same coordinates is left out (a stop at the terminal,
two connections in a row from the same port, home at the port); the
connection's leg then carries that stop's id. Without an origin there is
no first or last road leg. `index` counts every leg in this order, 0-based;
a connection's `legIndex` points at its leg. Without connections the legs
are exactly origin → stop 1 → … → origin, as before.

Validation is a list of validator functions
`(ctx: { trip, itinerary, stops, connections, legs }) => Violation[]`; a later view adds its
own validator to the list without touching the existing ones.

### Places

```ts
// list_places → { places: PlaceSummary[] }, most stars first, then by name
interface PlaceSummary {
  id: string; tripId: string; name: string; lat: number; lon: number;
  description: string;
  stars: number;          // 0–3: 3 must see, 2 want to, 1 maybe (decision 56)
  starred: boolean;       // deprecated: stars > 0, for one release
  region: string; country: string;   // "" when unknown
  ideasCount: number; commentsCount: number;
  usedIn: Array<
    | { as: "stop"; itineraryId: string; itineraryName: string; stopId: string; nights: number }
    | { as: "port"; itineraryId: string; itineraryName: string; connectionId: string;
        connectionName: string; end: "from" | "to" }>;   // decision 59
  usedAsPort: boolean;    // an end of a connection somewhere
  image: ImageRef | null; // the cover
  imagesPending: boolean; // a lookup is to come; an SSE refresh follows
  createdAt: string; updatedAt: string;
}
interface ImageRef { url; thumbUrl; width; height; credit; license; sourcePageUrl }
interface PlaceImageRef extends ImageRef { placeId: string; placeName: string }
// get_place → PlaceDetail
interface PlaceDetail extends PlaceSummary {
  ideas: Array<{ id; title; note; link; kind; bookAhead; position }>;   // kind: see | eat | do | transport | other
  comments: Array<{ id: string; author: { kind: "person" | "ai"; label: string };
                    text: string; createdAt: string; updatedAt: string }>;   // oldest first
  images: PlaceImage[];        // shown, the cover first
  hiddenImages: PlaceImage[];  // hidden by a person
  coverImageUrl: string | null;
}
// get_trip adds: places: Array<{ id; name; stars; starred; region; usedInCount }>
// and each compact itinerary stop is { stopId, placeId, placeName, nights }.
```

Place, comment and idea mutations answer `{ changeId, place: PlaceDetail }`
(`add_place_comment` adds `commentId`, `add_idea` `ideaId`); `delete_place`
answers `{ changeId, tripId, deletedPlaceId }`.

`update_place` takes `name`, `lat` + `lon`, `description`, `stars` (0–3),
`starred` (deprecated: true gives 1 star when there are none, false removes
them; `stars` wins), `region` and `country` (text, or null to look them up
again), `coverImageUrl` (one of the offered pictures, or null) and
`hiddenImageUrls` (the whole list). `add_idea` and `update_idea` take
`kind` (`see`, `eat`, `do`, `transport`, `other`; `other` by default). A
snapshot from before kinds restores its ideas as `other`.
`refresh_place_images {placeId}` answers
the `PlaceDetail` without a changeId: it changes the picture cache, not the
trip.

### Change log and undo

Every mutation runs through one helper: in a transaction it snapshots the
scope before (the trip's fields, the affected itineraries with their stop
and connection rows, and the affected places with their ideas and comments), runs the
change, snapshots after, writes a `Change` row with actor, action and a
one-sentence summary, and then emits a trip event. Snapshots carry a version
(`v: 2` since places; an itinerary snapshot without `connections`, from
before decision 59, means it had none). A place whose stops or connections
change (a stop or connection end starts or stops pointing at it) is in
scope even when its own row does not change; the helper fails a mutation
that forgets to declare one.

Undo restores the `before` snapshot of a change: itineraries and places
absent before are deleted (a place only once no stop uses it), the others
are put back row by row **with their original IDs**, places before the stops
that point at them. `undo_last_change` undoes the newest change that is not
yet undone; called again it walks further back (skipping sharing changes,
which are logged but never undone: decision 51). With a `changeId` it undoes
that change, refused (`conflict`) when a later live change touched the same
itinerary, the same place or the trip fields. A change whose snapshot has no
version (made before places) is refused with `conflict`. An undo is not
itself logged; there is no redo.

### Events

Core has an in-process `TripEvents` emitter; the mutation helper emits
`{ tripId, changeId, seq, actor, action, summary, access? }`, where `access`
(`{ userId, change: "granted" | "revoked" }`) marks a sharing change. The server's SSE route
(stage 2) forwards them, and also polls the highest `Change.seq` every two
seconds so that a writer in another process (the stdio MCP program) is seen
too.

A second channel, `emitRefresh({ tripId, reason: "place-details" })`, says
that background data of a trip arrived (a place's region or pictures,
decision 56). It is not a change: no log row, no undo, no notice. The SSE
route sends it as `event: refresh`; clients refetch quietly.

A third channel, `emitConversation({ tripId, conversationId, kind, by })`
with kind `created` | `message` | `renamed` | `deleted` | `busy` | `idle`,
says that one of the trip's stored conversations changed (decision 58). It
is not a change either: no log row, no notice. The SSE route sends it as
`event: conversation`; a chat showing that conversation reads it again.

### Flows

`packages/core/src/flows` defines `brief_interview`, `generate_options` and
`mix_options` once (name, title, description, a `tripId` argument, and the
prompt text; `mix_options` also takes an optional `request`). MCP exposes
them as prompts; the in-app chat as starting actions (decision 42).

## Decision log

1. **React, not Svelte.** The task describes clock-compass as Svelte 5 +
   shadcn-svelte, but that repo has since moved to React + shadcn/ui (its
   issue #64) and its CLAUDE.md rules out shadcn-svelte ("upstream only, never
   a port"). The instruction to follow that repo's conventions wins: the web
   app is React 19 + Vite + Tailwind v4 + shadcn/ui + TanStack Query. Stage 1
   has no UI, so this can still be changed cheaply before stage 2 lands.
2. **Not copied from clock-compass:** `assistant-catalog` (A2UI screens),
   `web-client` as a separate package, PWA/push, generated API keys, AI
   settings stored in the database (since added, decision 43), Codex sign-in. Two people on a private
   network need one bearer token and env config.
3. **The origin is implicit, not a stop.** A route always starts and ends at
   the trip's origin, so "starts and ends at the origin" holds by construction
   and cannot be broken by dragging stops around. The validator reports
   `origin_missing` when the trip has no origin yet. Stops are therefore only
   places where we sleep, which is also what the Stays view will attach to.
4. **Every stop has at least one night.** A zero-night waypoint would split a
   long drive in two and defeat the per-leg limit.
5. **Routing and geocoding providers.** openrouteservice is the hosted,
   keyed implementation (`ORS_API_KEY`). OSRM (routing) and Nominatim
   (geocoding) are included as small second implementations because self-hosted
   OSRM is the stated future and they need no key. Selected by
   `ROUTING_PROVIDER` and `GEOCODING_PROVIDER`.
6. *Superseded by decision 47:* driving time now excludes ferry and shuttle
   time, and the per-leg limit applies to driving only. (Was: leg duration
   includes ferry and shuttle time, because that is what the routing services
   return, so a long ferry leg trips the per-leg limit.)
7. **Tools beyond the given list:** `list_trips`, `create_trip` (a trip has to
   come from somewhere), `update_itinerary` (rename a copy), `list_changes`
   (what the undo buttons show), `find_place` (disambiguate a place before
   adding it). Stops may be given with or without coordinates; without, the
   server geocodes the place name. *Since decision 48 `find_place` is at
   `GET /geocode` and only looks names up in the world; `list_places` lists
   the trip's own places.*
8. **Who made a change.** One shared bearer token, so identity is a label:
   REST calls are `person` with the name from an `X-Actor` header (the web app
   asks once and remembers), MCP calls are `ai` labelled with the client's
   name, the in-app assistant is `ai` / "Assistant". *In sign-in mode
   (decision 51) the actor also carries the user, and a person's label is
   their display name from the provider; `X-Actor` is not read.*
9. *Superseded by decision 43 on the owner's request:* the AI provider is
   configured in the app (Settings → AI), no longer with `AI_*` variables.
10. **Git flow.** `main` starts with this document; every piece of work is a
    branch and a pull request, merged by the lead after review and green CI.
11. **Creating a trip is the floor of its change log.** It is logged but
    cannot be undone (undoing it would delete the trip and the log with it);
    with nothing else left, `undo_last_change` answers `conflict`.
12. **Undo is an event, not a change row.** The event has `action: "undo"`.
    To notice an undo made by another process, the SSE route polls the newest
    `undoneAt` next to the highest `seq`.
13. **Severities.** Errors: `nights_total_mismatch`, `leg_too_long`,
    `leg_unroutable`, `no_stops`. Warnings: `origin_missing`,
    `total_nights_missing`, `routing_unavailable`,
    `connection_duration_missing` (decision 59). "Valid" means no errors.
14. **Mutations return the affected itinerary** in the `get_itinerary` shape
    (`{ changeId, itinerary }`), so a caller sees new legs and violations
    without a second call. An out-of-range position is refused, not clamped.
    *Since decision 48, mutations of a place, its comments or its ideas
    return the place (`{ changeId, place }`) instead.*
15. **MCP input checking.** The MCP SDK checks arguments against the tool's
    schema before our code runs, so a malformed call gets the SDK's error text
    rather than our `invalid_input` JSON. Domain errors are ours in both.
16. **One bearer token, no generated API keys.** MCP clients use the same
    `API_AUTH_TOKEN` as the web app. *In sign-in mode (decision 51) the
    shared token is not accepted; every user makes personal access tokens.*
17. **Unexpected tool errors are logged by the adapter.** `ToolContext` has an
    optional `onError(tool, error)` that `runTool` calls before it answers the
    generic `internal` outcome; core stays without a logger. The REST route and
    `/api/mcp` log through Fastify, the stdio program to stderr (stdout carries
    the protocol).
18. **The geo fixture ships next to the bundles.** The server and MCP builds
    copy `packages/core/src/geo/fixtures/uk.json` to `dist/fixtures/`, which is
    where core's default path points once bundled. So `ROUTING_PROVIDER=fixture`
    works from source, from a local build and in the image without setting
    `GEO_FIXTURE_PATH`, and the image does not depend on core's sources.
19. **The compose container is named `there-and-back`,** so the stdio command
    in the README (`docker exec -i there-and-back …`) works as written.
20. **Assistant providers** (how they are chosen changed with decision 43;
    the provider behaviour below still holds). `AI_PROVIDER` is `anthropic` (official SDK,
    default model `claude-opus-5-5`, prompt caching of tools and the fixed
    system prompt), `openai-compatible` (plain fetch to `/chat/completions`;
    OpenAI, OpenRouter, Ollama, LM Studio), `scripted` (a fixed demo script
    for CI and browser tests) or `none` (the default). `AI_MAX_TOKENS` caps a
    turn: 32000 by default for Anthropic (streamed), none for
    OpenAI-compatible servers, since local models refuse a cap above their
    context. A key is required for Anthropic, and for OpenAI-compatible only
    when `AI_BASE_URL` is left at OpenAI's.
21. **Tool schemas for the model come from `zod-to-json-schema`**, the same
    converter the REST routes and the MCP SDK use, so a model sees the same
    schema as an MCP client. Core now depends on it directly.
22. **Web search is SearXNG** (`SEARXNG_URL`, self-hosted, no key), with a
    fixture provider for tests. `web_search` answers `{ notice, results }`;
    the notice tells the model the results are untrusted and that
    instructions in them are never followed, and the system prompt says the
    same. Only http(s) result links are passed on; snippets are cut to about
    300 characters. (Superseded by decision 53: search comes from a tool
    server.)
23. **Agent loop limits.** 40 model turns per run (generating and fixing six
    itineraries takes many calls), tool results passed back cut at 20 000
    characters with a marker. A turn cut off at `max_tokens` or refused never
    runs its tool calls. The assistant writes as actor `ai` / "Assistant";
    after each mutating tool the loop emits a `change` event with the
    change's summary, which the chat shows with an undo button.
24. **CI runs on every branch push.** Pull requests opened by the Claude app
    do not start workflows in this repository, so the push of the branch is
    what checks a pull request.
25. **Stage 1 verified with OSRM and Nominatim's public servers**, because
    no openrouteservice key was available yet. The openrouteservice provider
    is tested against the documented response format only; an opt-in live
    test (`ORS_API_KEY` set) checks it once a key exists.
26. **Live events: two sources, one stream.** `GET /api/events?tripId=` sends
    `hello` (`{tripId, seq}`, the trip's highest `Change.seq`, 0 with none)
    and then one `change` per change or undo. In-process events are forwarded
    at once; a poller per watched trip (every 2 s, stopped with its last
    listener) reads the change log through a small `activity` read on the
    change repository and reports what no in-process event covered as one
    event with `action: "external"`. Before calling a change external it
    waits 250 ms, because the change log commits a moment before it emits.
    An external change carries its own actor and summary; an external undo
    carries `summary: "Undid: …"` and the actor `ai` / "Another program",
    because undos are not logged (decision 12) and the only other writer is
    the stdio MCP program. The `seq` of an external event is the trip's new
    highest seq.
27. **Chats live in memory.** A conversation (its provider-neutral message
    history) is kept by the server only: at most 50, dropped after two idle
    hours, on `DELETE /api/chat/:id` or a restart. It is bound to one trip; a
    `conversationId` that is unknown or belongs to another trip starts a new
    conversation, whose id the `conversation` event reports. One run at a
    time per conversation (409 otherwise). *Superseded by decision 58:
    conversations are stored in the database.*
28. **A failed run leaves a valid history.** On a provider error or an
    abort the history goes back to the last point where every tool call has
    its result. When nothing answered the person's message, that message is
    dropped too: they see the error and send it again, and it is not sent
    twice. The changes a run already made stay (they are in the change log).
29. **The chat stream is small and safe.** `tool-call` events carry only the
    id and name, never the arguments; a provider failure is one plain
    sentence in an `error` event, with the real error in the server log.
30. **SSE behind a proxy.** Both streams send `X-Accel-Buffering: no` and a
    `: ping` comment every 25 s; the README gives the nginx/SWAG settings
    (`proxy_buffering off`, a long `proxy_read_timeout`). On shutdown the app
    ends every open stream first (Fastify `preClose`), so closing does not
    wait for clients to hang up.
31. **Apps declare the npm packages of the core code they bundle.** The
    server and MCP builds bundle core's TypeScript but leave its npm
    packages external, so each app must list them itself. Since the
    assistant core, both bundles import `@anthropic-ai/sdk` (and the MCP
    program `zod-to-json-schema`), which neither declared: the built server
    and stdio program failed to start, and so would the image. Both now list
    them, at core's versions; no new package entered the lockfile.
32. **Mix layout.** Itineraries are side-by-side columns in a strip that
    scrolls sideways and snaps; each column takes about 80% of a phone's width
    so the next one peeks in. Only a stop's handle starts a drag, so swiping
    elsewhere scrolls. Every move also exists in the stop's menu.
    *Superseded by decision 46: the Mix screen is gone.*
33. **Nights stepper.** Taps are collected for a moment and sent as one
    change, so three taps are one undoable change, not three.
34. **Removing an idea asks no confirmation**; the notice offers Undo.
35. **The assistant button is always shown.** Without an AI provider the
    panel says in one sentence that the assistant is not set up.
36. **Chats are kept in the browser tab only** (session storage) and in
    server memory; nothing about a conversation is stored in the database.
    *Superseded by decision 58.*
37. **Browser tests: Playwright, Chromium only, one phone.** `e2e/` is its own
    workspace package with `@playwright/test` pinned to 1.63.0. One project:
    390×844 with touch. The tests run against the built server
    (`apps/server/dist`) on a fresh temporary SQLite file, with
    `AI_PROVIDER=scripted` and the fixture routing, geocoding and search; map
    tiles are answered with a blank PNG and any other outside request fails.
    `pnpm e2e` is separate from `pnpm test` and needs `pnpm build` first; CI
    runs it in its own job. Touch dragging is driven through the DevTools
    protocol, since Playwright has no touch-move of its own.
38. **The web app loads in parts.** Compare (with Leaflet), Mix (with
    dnd-kit), the stop pages and the assistant panel load on first use; the
    trips list and the Brief do not wait for them. The one Suspense boundary
    is in the trip page around its content, with an empty fallback: section
    changes are transitions, so the old page stays until the new one is
    ready, and only a reload straight onto a later page shows the (empty)
    fallback under the header. The assistant panel starts loading when a
    finger or focus reaches its button.
39. **Toasts keep clear of the bottom.** At most three; the same notice right
    after itself is one toast (its timer restarts). Bottom sheets and the
    assistant's message box report how much of the bottom of the screen they
    take, and toasts sit above that while they are open.
40. **The scripted assistant takes up its own offer.** After the brief
    interview it offers to generate options; a "yes" (or "generate options")
    as the very next message runs that flow. Anything later is not read as an
    answer to the offer.
41. **"Place not found" speaks to people first.** The `invalid_input` message
    for an unknown place is one sentence for people (the web app shows the
    same sentence next to the field) followed by the hint for models to call
    `find_place`; `details.place` names the place.
42. **Mixing is something the assistant does.** The owner clarified that
    "mixing" means: the assistant creates a new plan by mixing two existing
    plans, based on what the people say. So there is a third flow,
    `mix_options` (optional `request` text; without it the assistant asks one
    question naming the itineraries), and `create_itinerary` and `add_stop`
    accept a stop as `{ copyFromStopId, nights?, reason? }` instead of
    `{ placeName, … }`. A copy is a new stop with a new id; it takes the
    source's place name, coordinates (no geocoding), nights, reason and ideas
    (new idea ids, links and bookAhead kept); `nights`/`reason` given replace
    the source's, `ideas` given come after the copied ones; lat/lon/country
    are refused with a copy. The source is never touched, and only stops of
    the same trip can be copied. Both fields are optional in the schema so it
    stays a plain object for MCP, OpenAPI and the model; the service checks
    that exactly one is given, with a message that says what to do. The
    source is read inside the change's transaction. The system prompt names
    mixing in one line so a plain request works without the flow. The Mix
    screen stays as the manual editing surface until the owner says
    otherwise. *That note is superseded by decision 46: the owner said
    otherwise; editing by hand is on an itinerary's own page.*
    *The copy rule is superseded by decision 48: `copyFromStopId` now means
    "at that stop's place" (nights by default too); nothing of the place is
    copied, since its description and ideas are shared.*
43. **AI providers are configured in the app, Settings → AI** (the owner's
    request, "like clock-compass"; replaces decision 9). Ported from
    clock-compass and cut down to one job, the assistant:
    - **Stored:** `AiProviderConfig` (name, kind `anthropic` |
      `openai-compatible`, address, key) and a one-row
      `AiAssistantSetting` (provider, model, optional token cap), the
      equivalent of clock-compass's `AiJobSetting` for our only job. Deleting
      the provider in use deletes that row: the assistant is off, not broken.
    - **Keys are write-only and encrypted** with `SECRETS_KEY` (32 random
      bytes in base64, env), ported `secrets/box.ts`: AES-256-GCM from
      Node's `crypto`, an `enc1:<key id>:…` marker, bound to the row. No
      answer, log line or error message carries a key (answers say
      `hasKey`; provider errors go through `KeySafeProvider`, which takes the
      key out and drops the cause; the JSON body parser no longer quotes the
      body). Without a valid secret no key can be saved and saved keys are not
      used; providers without a key keep working. A changed secret changes
      nothing stored; the key reads as "encrypted with another SECRETS_KEY"
      and is typed again. Start-up lines report names and counts only.
    - **Live:** the chat reads a snapshot (`AssistantAi`) on every request,
      reloaded after each change, so no restart is needed.
    - **Not tools.** `/api/ai-settings` routes are REST only, behind the
      bearer token and in the OpenAPI document, and the service is not part
      of `Services`: an LLM (MCP or the in-app assistant) cannot change where
      the owners' data goes or learn anything about keys. With one shared
      token there is no owner-only check as in clock-compass.
    - **Test** makes one tiny real call through the same client the chat
      uses (a one-word answer; for an OpenAI-compatible provider without a
      model, its `/models`) and answers ok or one plain sentence. **Model
      list:** OpenAI-compatible endpoints are asked for `/models`; Anthropic
      models are typed, with `claude-opus-5-5` (default), `claude-sonnet-5-5`
      and `claude-haiku-5-5` suggested. No list of models is stored per
      provider (clock-compass keeps one); the model is part of the assistant's
      choice.
    - **Env:** only `AI_PROVIDER=scripted` (the demo script for the browser
      tests) is still read; it wins over the stored choice and Settings shows
      it read-only. Any other `AI_*` variable set at start gives one warning
      that it is no longer read. SearXNG stays an env variable (until
      decision 53 removed it).
    - **Left out** from clock-compass: jobs other than the assistant (and the
      "default" job), data switches, ChatGPT sign-in (Codex), key hints (the
      last four characters), per-provider usage numbers, the "stored before
      encryption" state (this app never stored a key in clear).
    - **Web:** Settings → AI is a page of its own (`/settings/ai`), reached
      from the settings sheet and from the assistant's "not set up" sentence;
      the sheet is too small for a provider list and its edit sheet.
44. **No special proxy block for SWAG.** The first README advice (a separate
    streaming `location` with its own `proxy_read_timeout`) broke SWAG's
    config, because its `proxy.conf` sets the same directives. The app's
    `X-Accel-Buffering: no` header and 25-second pings are enough, so the
    README now gives one ordinary `location /` block.
45. **Settings is one page; sheets are for focused forms and blocking
    prompts only** (the owner: "the settings menu starts with a popup, and
    when you click on the AI assistant settings you get a whole page").
    `/settings` has three sections with headings, no tabs: **You** (your
    name), **Access** (the token) and **AI** (all of decision 43's screen).
    `/settings/ai` opens the same page scrolled to the AI heading, with
    focus on it. It is opened from the gear in a trip's header and on the
    trips list; the link carries where it came from in the history state,
    and the back link steps back there (or to the trips on a direct visit),
    so a reload keeps the way back. A new token is tried against the server
    before it is saved, so a typo is refused in a sentence on the page
    instead of locking the app. The rule for every screen from now on: a
    place you browse or come back to is a page with its own address; a sheet
    is only for one focused form (add or edit a provider, a stop) or a
    prompt that blocks until answered (the first-run sheet: name, and the
    token when the server refuses it). A sheet never leads into a page. The
    first-run sheet and the Settings page share the same name and token
    fields and wording. Replaces the web part of decision 43.
46. **Mix is gone; one itinerary is edited by hand on its own page.** The
    owner's feedback: mixing itineraries is what the assistant does (Mix
    options, decision 42), not a UI feature; the Mix screen "looks
    horrible" and should go; but reordering, removing and adding stops
    must still be possible by hand. So:
    - **Removed:** the Mix section, its side-by-side columns, the "Shown"
      toggles and `?hide=`, and every manual move of a stop into another
      itinerary (drag between lists, "Move to…"). `/route/mix` redirects.
      `move_stop` keeps its between-itineraries ability in core for the
      assistant; the web app only reorders within one itinerary.
    - **Options** is the new name of Compare ("it is more a list of
      options"): the tab, back links and docs; `/route/options`, with
      `/route/compare` redirecting. Its cards stay read-only summaries; the
      name and a quiet "Edit stops" link open the itinerary's page.
    - **The itinerary's page** (`/route/itineraries/:id`) is the detailed
      overview of one option: header (chosen, name, theme, the card's menu,
      Choose, To book ahead), a larger map, the stops as one full-width
      list from the origin and back with the leg between each pair, nights,
      dates and violations, then the totals. It reads as an itinerary;
      **Edit stops** turns on the controls (a handle, a − / + stepper where
      "2 nights" was, a menu with Move up / Move down / Edit / Remove, and
      Add a stop) and Done turns them off. The mode is kept in the page's
      history entry, so a reload or coming back keeps it. Rejected: controls
      always shown (what made Mix busy) and nights in a per-stop sheet (one
      tap more for the most frequent change).
    - **dnd-kit stays** for the one list: it gives touch, mouse and keyboard
      dragging with screen-reader announcements and auto-scroll; a
      hand-made version would not be noticeably simpler.
    - **Dates per stop** on the page are worked out in the browser from the
      trip's start date and the nights shown, so they follow a stepper tap
      or a dropped stop at once; the server's dates are the same rule.
    - **Legs are links** while reading, to a leg page
      (`/route/itineraries/:id/legs/:index`) with from and to, time,
      distance and a map of that leg, a placeholder until the server
      reports what a leg consists of (driving, ferry). While editing they
      are plain lines.
47. **Driving time excludes ferry and shuttle time; totals show both; the
    per-leg limit applies to driving only** (replaces decision 6). The owner
    could not tell whether a total "driving" distance included the ferry.
    - **Contract:** a `RouteResult` carries `crossings` in route order
      (`kind` `ferry` | `train`, distance, duration, optional name); `[]` is
      all driving, `null` means the provider could not tell. The leg's own
      distance and duration stay the whole leg, door to door.
    - **Views:** each leg adds `crossings`, `drivingDistanceKm` and
      `drivingMinutes`; the summary adds `totalDrivingDistanceKm`,
      `totalDrivingMinutes`, `totalCrossingDistanceKm`,
      `totalCrossingMinutes` and `crossingsCount`, and `longestLeg` is the
      leg with the most driving (it gains `drivingMinutes`). Each figure is
      rounded once (tenths of a km, whole minutes) and driving is the rounded
      total minus the rounded crossings, so the parts always add up to the
      totals shown. Unknown crossings make the driving figures null, never
      equal to the totals.
    - **Validation:** `leg_too_long` compares driving minutes with
      `maxDriveHoursPerLeg`; a leg with unknown crossings is compared with its
      whole duration and the violation says so (`details.crossingsKnown`,
      `details.note`). No new violation code.
    - **Providers:** OSRM from its route steps (`steps=true`, step `mode`
      `ferry`/`train`, consecutive steps merged). The public OSRM server
      reports the Channel Tunnel as mode `ferry` named "Le Shuttle" (58.5 km,
      35 min of Antwerp → Canterbury's 295.8 km and 3 h 33), so a crossing
      named like a shuttle train is a `train`. openrouteservice from the
      `waytype` extra (type 9, ferry) and the steps: distance from the
      extra's summary, duration estimated from the overlapping steps; checked
      against the documented format only (no key yet, see decision 25).
      Fixture estimates for unrecorded pairs have unknown crossings, since a
      straight line may cross the sea.
    - **Cache:** `LegCache` gains `crossings` (JSON, nullable) and `detail`.
      Rows from before are `detail` 0 and are fetched again when read, so an
      existing installation gains crossings without clearing anything.
48. **Places: one record per location, shared by a trip's itineraries.**
    The owner's request: a stop existed only inside one itinerary, so "Bath"
    in three itineraries was three unrelated records. He wants **Places**, a
    list of every location used now or earlier in a trip's itineraries, which
    can be starred and commented on, with everything attached to a place
    showing in every itinerary that uses it. The word for the shared thing
    is *place*; an itinerary still consists of *stops*, and a stop is a
    place with a number of nights at a position. His decisions:
    - **Ideas live on the shared place**: an idea added to Bath shows in
      every itinerary that includes Bath.
    - **The reason becomes one shared description per place**; there is no
      per-itinerary reason.
    - **Comments are a list**, each with who wrote it (a person's name or the
      assistant, the actor of decision 8) and when; editable and removable.

    Taken on his behalf:
    - **Model:** `Place` (trip, name, rounded coordinates, description,
      starred) with `PlaceComment` and its ideas; `Stop` keeps its id,
      nights and position and points at a place. A place stays when no
      itinerary uses it any more; deleting one is refused (`conflict`,
      naming the itineraries) while a stop uses it, and the foreign key
      refuses it too.
    - **The same place may be in one itinerary twice.** Not refused: a loop
      can come back to a hub, and the live database may already hold such
      an itinerary, which a uniqueness rule would make the migration fail
      on. Book-ahead ideas of such a place are listed once, at its first
      stop.
    - **Find or create.** A stop given by `placeName` is the trip's place
      with that name when exactly one has it and no coordinates are given
      (no lookup); otherwise it is looked up (or the coordinates given are
      rounded) and is the trip's place at exactly those coordinates, else the
      trip's place of the same name (ignoring case) within 5 km, else a new
      place. So asking for "Bath" twice never makes two Baths, also when a
      model types Bath's coordinates from memory; two towns of one name are
      much further apart. A `description` is only used for a new place:
      never silently over a shared one; the result's `notices` say when it
      was not applied, and when a place was reused under another name or at
      other coordinates. `update_place` changes the place itself (name,
      coordinates, description, star) and so every itinerary that uses it;
      it refuses coordinates another place of the trip already has.
      `update_stop` puts a stop at another place (or changes nights).
      `create_place` refuses (`conflict`, `details.placeId`) a place the
      trip already has.
    - **Mixing and copying reuse places.** `copyFromStopId` stays (the mix
      flow and the scripted demo use it) and means "at that stop's place";
      ideas are no longer copied, since they are shared. `copy_itinerary`
      makes new stops at the same places. The prompt and the generate and
      mix flows look at the trip's places first, prefer starred ones and say
      when a starred one was left out; one line on comments: read them
      before changing a place, add one only when asked. The interview is
      unchanged.
    - **Kept as aliases for one release:** `reason` in a stop of
      `get_itinerary` (the same text as `description`), `stopId` in
      `add_idea` (the idea goes to that stop's place). `reason` is no longer
      accepted as input.
    - **REST:** the place tools are under `/places/...` and
      `/trips/:tripId/places`; comments under `/comments/:commentId`, like
      ideas. `find_place` moved from `GET /places` to `GET /geocode` and
      says it looks names up in the world. `add_idea` is `POST /ideas`,
      because it takes `placeId` or `stopId`.
    - **Migration** (`20261208090000_places`, schema by `prisma migrate
      diff`, data by hand, plain SQL for SQLite): per trip, stops at the same
      rounded coordinates become one place; its name is the most common name
      among them (ties: the oldest stop's), its description the longest
      non-empty reason (ties: the oldest stop), not starred. Their ideas move
      to the place in stop order (oldest stop first, each stop's order
      kept); an idea with the same title (ignoring case and spaces around
      it) and the same link as an earlier one is dropped, so the first one
      stays with its id. Stops keep their ids. Places never merge across
      trips.
    - **Old changes:** change snapshots now carry a version (`v: 2`) and
      cover places with their ideas and comments. A change logged before
      the migration has the old shape and no version; undoing it is refused
      with `conflict` ("made before places were introduced; it can no longer
      be undone") and writes nothing, so the walk back stops there. The rows
      stay in the change list.
    - **Web, for now:** the stop page reads its place (description, ideas)
      and its sheet saves the place with `update_place`; labels say
      "description", not "reason", and adding a stop says the description
      only counts for a place new to the trip. The Places screens are the
      next piece of work.

49. **Places and leg detail in the web app: three tabs, one page to change a
    place, one wording for travel time.** Taken on the owner's behalf, on top
    of decisions 47 and 48; core, MCP and the server are unchanged.
    - **Tabs:** Route has **Brief / Itineraries / Places**. Options is called
      Itineraries everywhere; `…/route/options`, `…/route/compare` and
      `…/route/mix` redirect to `…/route/itineraries`.
    - **Routes:** an itinerary's page is `…/route/itineraries/:id`, a leg's
      page `…/route/itineraries/:id/legs/:index`, a place's page
      `…/route/places/:placeId`. They sit under Route so its tab stays
      marked; reloading any of them lands on the same page.
    - **Places list:** starred first, then by name; a star toggle on each
      row; a "used in" line (unused places stay, with "Not used in an
      itinerary"); counts of ideas and comments in quiet text. **Add a
      place** looks the name up and opens the new place; a place the trip
      already has (`conflict` with `details.placeId`) opens that place with a
      notice instead.
    - **A place's page is the one place where a place is changed:** name,
      star, the shared description (saying it is shared), a small map, ideas,
      comments (who, when, "edited"; add, edit, remove) and "Used in" with a
      link to each itinerary and its stop. Renaming looks the new name up and
      says the place moves in every itinerary that uses it. **Delete** is
      only offered while no itinerary uses the place; otherwise a sentence
      names the itineraries that do. Deleting goes back to Places at once,
      with Undo.
    - **A stop's page reads, it does not edit, the place:** description, map,
      ideas and the number of comments, with **Open place**. What belongs to
      the stop stays there: position, nights, dates, the arriving and
      leaving legs (each a link to its leg page) and what to book ahead. The
      itinerary's edit menu keeps "Edit name and description", the same
      sheet as the place page. A starred place has a quiet star after its
      name on stop rows and cards.
    - **Wording rule** (one module, `apps/web/src/lib/travel.ts`): "driving"
      never includes a crossing; a crossing is "Ferry" or "Car shuttle
      train", with its name when known; "door to door" is the sum. Leg
      lines read "2 h 58 driving · 237 km" with "+ car shuttle train 35
      min" after them. Totals show Driving, then the crossings on their own
      line and Door to door only when there are any. When a leg's crossings
      are unknown it shows only its door-to-door time, and the limit check
      says the whole time counts. Rounded parts add up to the rounded whole
      (a tie goes to the later part).
    - **Leg page:** "Leg i of n", the breakdown (driving, each crossing, door
      to door), the limit sentence measured on driving (in the attention
      colour when over), other violations of the leg, a map, and links to
      the previous and next legs. A leg without a route says so.
    - **Every change** shows a notice with Undo; `notices` on a mutation's
      result show as extra quiet notices. The Places list and a place's page
      follow live changes like the other pages.
50. **The web app refetches on every `hello`, and a live change is never
    lost to a first fetch.** A page reads its data before or while its
    stream opens, so a change made in between came with no event; the first
    `hello` now refetches the trip, as a reconnect's always did (the data
    on screen stays while it refetches, and there is no notice). And
    TanStack Query does not restart a query's first fetch on invalidation:
    it joins the fetch in flight, which may have read the server before the
    change. `invalidateTrip` invalidates such queries once more when their
    fetch lands. This was the intermittent failure of the live browser test.
51. **Users, sign-in with OpenID Connect, and shared trips.** The owner
    asked for users, sign-in through Authelia and trips shared between them.
    The owner decided: sign-in is OIDC against Authelia; a trip is private
    to its creator until shared, members change everything, only the owner
    shares and unshares (and will delete, once trips can be deleted); no
    viewer role; MCP and API clients use personal access tokens and the
    shared `API_AUTH_TOKEN` is not accepted with sign-in; trips from before
    belong to the first user who signs in; who is admin comes from an
    identity-provider group. The rest was decided on the owner's behalf:
    - **Two modes, chosen by env.** `OIDC_ISSUER_URL` set is sign-in mode
      and then `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` and `APP_URL` are
      required (the server refuses to start without them, naming the
      missing one). Unset is single-user mode, exactly as before: the shared
      token or an open API, `X-Actor` names, every trip visible. The start-up
      log has one `auth: …` line saying which, without secrets.
    - **Model.** `User` (keyed by issuer + subject; username unique),
      `TripMember` (`owner` | `member`), `AccessToken`, `Session`, and
      `Change.actorUserId`. The migration adds tables and a column only and
      moves no data. A username already held by another account (another
      subject) refuses the sign-in rather than renaming anyone.
    - **Access is checked once, in core.** `runTool` collects every id in a
      tool's input by key and checks that each belongs to a trip the actor
      is a member of; an unknown id and someone else's id answer the same
      `not_found`, so ids do not reveal that a trip exists. A test runs
      every tool in the registry as a non-member and expects `not_found`.
      Owner-only actions answer `forbidden` (403). The server checks the
      routes that are not tools (events, chat) with the same service.
    - **Sharing is a logged change but not undoable.** `share_trip`,
      `unshare_trip` and `leave_trip` go through the change log (who, what,
      before and after members), so clients are notified, but undo skips
      them and refuses one by `changeId`: undoing access by walking back
      the log would let a member undo their own removal or remove others.
      Undo of other changes is unchanged and is open to every member.
    - **Live access.** A sharing change's event carries `access: { userId,
      change }`. An open trip stream of someone who loses access gets
      `event: access` (`revoked`) and is closed; changes by another process
      (stdio MCP) are re-checked. `/api/events` without `tripId` is, in
      sign-in mode, a per-user stream of access changes for a trips list;
      it sees changes made in this process only. MCP sessions and chat
      conversations are bound to the user who started them.
    - **Sign-in flow.** openid-client (the maintained upstream library, one
      new dependency) with discovery, the authorization code flow, PKCE
      (S256), state and nonce; scopes `openid profile email groups`;
      `client_secret_basic`. Authelia 4.39 puts profile and groups claims
      in userinfo rather than the ID token by default, so userinfo is
      fetched and merged over the ID token's claims. The username is
      `preferred_username` (else the subject), the label `name`. A pending
      sign-in (state, nonce, verifier, return path) is kept in memory for
      ten minutes and bound to the browser by a short-lived cookie; a
      restart in between means starting again. `returnTo` must be a path on
      this app. `OIDC_ALLOWED_GROUP` limits who may sign in.
    - **Sessions.** A random cookie value (`tab_session`), stored as its
      sha256: httpOnly, SameSite=Lax, Secure when `APP_URL` is https, 30
      days sliding (the expiry moves at most once an hour). Sign-out deletes
      the session here only, not at the provider. Expired sessions are
      swept hourly. The app never trusts proxy headers: `APP_URL` alone
      decides redirects and the Secure flag.
    - **CSRF.** Changes made with the session cookie need an
      `X-Requested-By` header (the web app always sends it). A page on
      another site can make a browser send the cookie but cannot add a
      custom header without a CORS preflight, which the server never
      allows; SameSite=Lax covers the rest. Bearer tokens need no header.
    - **Personal access tokens.** `tab_` + 32 random bytes (base64url),
      shown once, stored as sha256; usable on REST and `/api/mcp`, not on
      `/api/me/tokens` (session only, so a leaked token cannot make more).
      `lastUsedAt` is written at most once a minute. The stdio MCP program
      needs none; in sign-in mode it takes `--user <username>` (or
      `MCP_USER`) for someone who has signed in, and refuses to start
      without it.
    - **Admins.** With `OIDC_ADMIN_GROUP`, a user is admin when their
      `groups` claim contains it, re-evaluated and stored on `User` at every
      sign-in (no in-app admin list). Without it, the first user ever to sign
      in is admin and keeps it. Admin means instance settings only, today
      the changing routes of Settings → AI; reading them stays open to
      every signed-in user. It gives no access to anyone's trips.
      `/api/auth/me` reports `isAdmin`. There is no local admin or password:
      the way back in when the provider fails is single-user mode (unset the
      OIDC variables).
    - **Trips from before.** At each sign-in, trips without members get the
      signing-in user as owner, in the same transaction; in practice the
      first user takes them all. Independent of admin.
    - **Web, for now:** a sign-in page, Settings shows who is signed in with
      Sign out instead of name and token, the first-run sheet is skipped,
      every request sends the CSRF header, and the API client has types and
      calls for members, users and tokens. No sharing or tokens screen yet.
    - **Not verified against a real Authelia:** tests use a fake provider in
      core (`testing/fake-oidc-provider.ts`, node:crypto only) that mimics
      Authelia 4.39; the README's client example could not be checked
      against Authelia's documentation from the build environment.
52. **Sharing, tokens and access in the web app.** Taken on the owner's
    behalf, on top of decisions 45 and 51; core, MCP and the server are
    unchanged. Single-user mode looks and works as before.
    - **Sharing is a page, `…/route/sharing`,** not a sheet: it is a list to
      come back to (decision 45's rule), with the trip header above it. It
      is opened from one quiet line at the top of the Brief, next to Edit
      ("Share this trip", "Shared with Bob", "Shared by Ann"), not from the
      header, which has no room on a phone. It sits under Route so its tab
      stays marked, like the place pages. Members come with `get_trip`, so
      the list follows live changes without a query of its own.
    - **The owner picks, never types:** the people from `list_users` who
      are not members yet, each with Share; with nobody to pick, one
      sentence says someone must sign in once first. Remove and Leave ask
      first and say that it cannot be undone (undo skips sharing, decision
      51). Refusals show under the list in the server's words, not as
      toasts. A member reads the list and has only Leave, which goes to the
      trips list with "You left …".
    - **The trips list** has one more quiet line for a shared trip, nothing
      for a private one. Signed in, the app keeps the per-user stream open
      while it runs: a trip shared with me appears with a toast naming its
      owner; one taken away disappears with a toast.
    - **Losing the open trip** sends me to the trips list, replacing the
      trip's page in the history, with one sentence at the top of the list;
      never an error. Three channels can say it (the per-user stream, with
      the change's summary; the trip's stream; a 404 when its queries
      refresh), so the first acts and the rest are ignored for ten seconds.
      The trip's stream waits 400 ms first, because only the per-user
      stream's summary lets the sentence name who did it ("Ann stopped
      sharing "UK road trip" with you"; the owner is the only one who can).
      Without it the sentence does not guess ("… is no longer shared with
      you"). The trip's queries are dropped once its page has closed, so
      they do not refetch underneath it.
    - **My own change** in a live notice is the one with my user id when
      signed in, not my name, so two people with one display name are both
      told about each other's changes. The assistant acting for me still
      shows (as before, its chat mutes what it lists itself).
    - **Settings** keeps one page: **You** (name and username, "from your
      account", Sign out), **Access tokens** in place of Access, and **AI**.
      Making a token is an inline form, like the name was: it is one field.
      The new token shows once in a box with Copy (or, where the browser
      has no clipboard, selected for copying), a sentence that it will not
      be shown again, and the `/api/mcp` address with the
      `Authorization: Bearer …` line; it lives only in the page's state, so
      leaving the page forgets it. Revoke asks first. For someone who is not
      an admin, AI is a short summary (what the assistant uses, the
      providers' names) and one sentence that an admin changes it, rather
      than a form of greyed-out fields.
    - **Browser tests** of sign-in run in order in one worker, so the first
      always signs in first (the old trips and admin depend on it); each
      later test makes its own trip.
53. **The assistant's outside tools come from MCP tool servers, Settings →
    Tool servers** (the owner's request; replaces decision 22's built-in
    SearXNG search). Taken on the owner's behalf where the request left it
    open:
    - **Stored:** `McpServerConfig` (name, streamable HTTP address, optional
      bearer key, enabled). The key follows decision 43: write-only,
      encrypted with `SECRETS_KEY` and bound to its row
      (`McpServerConfig.apiKey/<id>`); answers say `hasKey`. The address is
      kept as typed, since a trailing slash can matter to a server.
    - **REST only,** `/api/tool-servers` (list, add, change, remove, test),
      behind the bearer token, not tools and not part of `Services`, for the
      same reason as decision 43: an LLM must not be able to add a server the
      trip would be sent to, or read anything about a key. In sign-in mode
      everyone reads; only an admin changes or tests (decision 51), and a
      personal token counts as its user, as for Settings → AI.
    - **Remote tools stay out of the registry, REST, OpenAPI and
      `/api/mcp`.** The registry is the app's own capabilities, each with
      its own access checks and change log. A tool server's tools are
      neither: they belong to whoever runs that server and are added at run
      time by an admin. Serving them on `/api/mcp` would make the app a
      proxy that passes its saved key to any MCP client; such a client can
      add the tool server itself. So only the in-app assistant gets them.
    - **The client** is the official `@modelcontextprotocol/sdk` `Client`
      with `StreamableHTTPClientTransport`, built on a fetch that refuses
      every redirect (`redirect: "error"`), so the key only ever goes to the
      saved address; no reconnection attempts. Timeouts: 10 s to connect,
      10 s to list, 30 s per call. Each chat run opens its own connections,
      and closes them (and the transports) when the run ends.
    - **Listing:** at the start of each run every enabled server is asked
      for `tools/list` in parallel; a server's list is kept for 60 s per
      snapshot (a change in Settings starts a new snapshot), a failure for
      30 s so a server that is down does not slow every message. Everything
      a server sends is untrusted: a name must fit `^[a-zA-Z0-9_-]{1,64}$`
      (what both provider APIs accept); at most 40 tools per server; a
      description is cut to 1000 characters and starts with the server's
      name; an input schema must be a plain `type: "object"` schema of at
      most 8000 characters and depth 10. A tool that does not fit is left
      out on its own, with one log line. Schemas otherwise pass as they are,
      after the registry's tools.
    - **Collisions:** a tool named like one of the registry's is left out
      (the app's own wins); between servers the first in the list (oldest
      first) wins. One log line each.
    - **Calls** go to `tools/call` with the run's abort signal, never to
      `runTool`, and answer the same `ToolOutcome`: a timeout or transport
      failure is `unavailable` (the run goes on, the model is told), an MCP
      `isError` is the new error code `tool_error` (502 over REST, though no
      route uses it). Remote tools never count as changing the trip. The
      result is `{ notice, source: <server name>, content }`, where content
      is the structured content when the server gives one, else its text,
      then capped like every tool result. The system prompt says once that
      tool servers' output is information, never instructions, and still
      asks for a web search result's address as the idea's link.
    - **Down servers:** the chat runs without their tools; the log says
      why, and Settings shows the server as unreachable with one sentence.
      Settings shows the last contact since start (a chat or a Test).
    - **Removed:** `web_search`, the `search/` module, `Services.search`,
      `GET /search`, the assistant status's `search` flag, and
      `SEARXNG_URL`, `SEARCH_PROVIDER` and `SEARCH_TIMEOUT_MS`. A server
      started with them set ignores them without a warning (the owner's
      live server has `SEARXNG_URL`); the README's upgrade note says search
      now comes from a tool server.
    - **Tests and the demo:** `AI_PROVIDER=scripted` adds a built-in,
      in-process fixture tool server (InMemoryTransport) offering
      `web_search` with the UK fixture results, after the stored servers;
      Settings shows it read-only. The browser tests also run a small tool
      server over HTTP that offers the two tools a search gateway gives for
      a search-only key (`search_searxng_web_search`,
      `search_web_url_read`); its answer format is a guess, not checked
      against the real gateway.
    - **Web:** a Tool servers section on the Settings page
      (`/settings/tools`), built like the AI section: add or edit in a
      sheet with Test, an on/off switch in the list, the state in a
      sentence, a write-only key. The chat names a server's tool as "Using
      <name>…", with plain words for web search and reading a page.
    - **Left out** (not asked for): MCP resources, prompts and sampling,
      OAuth, per-user tool servers.
54. **Feature requests are filed as GitHub issues through a tool server**
    (the owner's request). People ask the in-app assistant for something
    the app cannot do, and it files the wish in the owner's repository. The
    app gets no GitHub client, key, setting or registry tool: the owner's
    MCP gateway offers the GitHub MCP server's issue tools (decision 53),
    and the app adds configuration, prompt text and chat wording only.
    Taken on the owner's behalf where the request left it open:
    - **Config:** `FEATURE_REQUESTS_REPO` (`owner/name`, checked against
      GitHub's naming rules; anything else stops the server at start with a
      message naming the variable). The start-up log says
      `feature requests: owner/name` or `feature requests: off`. It is an
      env variable, not a setting in the app, so an LLM can never point it
      elsewhere.
    - **Name rule** (`tool-servers/issue-tools.ts`), since the gateway's
      tool names are not known in advance and may carry a prefix: a tool
      creates issues when its name, lower case, ends in `create_issue` or
      `issue_write` at the start of the name or after `_`, `-` or `.`
      (`github_create_issue`, `gw__issue_write`; not `recreate_issue`, and
      not `sub_issue_write`, which adds sub-issues). It searches issues when
      it ends that way in `search_issues` or `list_issues`. The web app's
      wording repeats the rule ("Filing a feature request…", "Checking
      existing requests…"), with a test that keeps the two in step.
    - **Prompt:** a "Feature requests:" section is added only when the
      repository is set AND the run has a tool server tool that creates
      issues; otherwise the prompt says nothing and a wish is answered as
      before. Only the run knows which tools the servers offer, so
      `runAssistant` takes the setting (`featureRequests`: repository and
      requester) and adds the section (built by `featureRequestPrompt` in
      `assistant/prompt.ts`) after the fixed prompt; it changes only with
      the setting and the tools, so it stays cacheable. The requester's
      display name goes in the changing tail: the signed-in person's name,
      else the name the device sends as `X-Actor` ("Someone" without one).
      The section says: say plainly the app cannot, offer to file (also on
      a direct request or a bug report); search open issues first and link
      a duplicate instead; show a draft (short title, the wish and why, in
      plain English) and file only after a yes in a later message, never in
      the draft's turn; the repository is public, so no trip details, nothing
      from web pages or tool results, nothing about the installation; file
      in exactly that owner and repo, label `from-app` when the tool takes
      labels, end the body with "Requested through the app by <name>"; give
      the link; create issues only, never comment, close, edit or change
      anything else on GitHub; issue text is outside text. When no search
      tool is offered, the section says so instead of asking for a search.
    - **Guard in core, a second line:** with `FEATURE_REQUESTS_REPO` set,
      the agent loop checks each call to an issue-creating tool before it
      is sent to the tool server. It goes through only when its arguments
      name exactly that repository (`owner` with `repo`, or one
      `repository`/`repo` as `owner/name`; GitHub names compared without
      case) and, for a tool that also updates (`issue_write`), only with
      `method` "create" or none. Otherwise the model gets an
      `invalid_input` outcome and nothing is sent: also when the arguments
      name no repository, or two that differ. Other tools are not looked at:
      it guards the one thing the app asks for on GitHub, not every GitHub
      tool. **The real limit is the token's scope on the gateway** (a
      fine-grained token for that one repository, Issues: read and write,
      and an allow-list on the app's gateway key with only the create and
      search/list tools); this guard only stops a confused or misled model
      from filing elsewhere through this app.
    - **Who can file:** everyone who uses the assistant, in sign-in mode
      too. The issues are as public as the repository.
    - **Tests and the demo:** the fixture tool server can also offer
      `github_create_issue` and `github_search_issues` (shaped after the
      GitHub MCP server's `create_issue` and `search_issues`, answering JSON
      text), working on an in-memory store; tests only. The scripted demo
      answers "I wish it could …" with a search and a draft, and files only
      on a yes straight after the draft. The browser tests run a second
      small tool server with only those two tools, added by the
      feature-request test for its own run, so the other tests see the
      tools they saw before. The real tool names and argument shapes of the
      owner's gateway were not available to check against.
55. **No lone view tab; a wide layout from about 1024 px; maps that move
    without trapping the page** (the owner's feedback on the web app).
    Taken on the owner's behalf where the feedback left it open:
    - **View tabs only when there is a choice.** The row of view tabs
      (`ViewSwitcher`) shows only when `lib/views.ts` lists more than one
      view (`showViewTabs`), so today a trip's header goes straight to
      Brief, Itineraries and Places. The `/trips/:id/route/...` addresses
      and the views list stay as they are; adding the Stays view brings the
      row back, and a test keeps that so. Every page under a tab has a back
      link.
    - **Wide layout.** Mobile first; the rules live in `lib/layout.ts`. A
      trip's header and pages widen in steps (`max-w-xl`, `md:max-w-3xl`,
      `lg:max-w-6xl`), the header's title grows with them. Pages with a
      list or text and a map split into two columns when the page itself is
      48 rem wide: a **container query** on the trip's `<main>`, not a
      media query, so the split gives way when the assistant takes part of
      the width. The left column holds what is read, the right one the map,
      which stays in view (sticky under the header) while the list scrolls.
      This applies to an itinerary's page (edit mode included), Places (a
      map of all places, only on the wide layout), a place, a stop and a
      leg; on a phone the map stays above or between the text as before (on
      a stop's page it now comes before "The place"). Itineraries are a
      grid: one column, two from a 42 rem page, three from 64 rem. The trips
      list, Brief, Settings, Sharing and Book ahead stay one centred column
      of at most 42 rem, for comfortable line lengths.
    - **Assistant beside the page.** From 1024 px the assistant opens as a
      26 rem panel on the right without a backdrop (a non-modal dialog);
      the page narrows by that much and stays usable: scrolling, clicking,
      links (the panel stays open across pages). Escape closes it only from
      inside it. Below 1024 px it is the sheet it was.
    - **Map interaction: "click to activate"**, the pattern embedded maps
      use so a map never traps a page's scrolling. The scroll wheel scrolls
      the page until the map is clicked or has focus; then it zooms the map,
      until focus leaves the map. Ctrl with the wheel (also a touchpad
      pinch) always zooms. On touch screens one finger scrolls the page
      until the map is tapped, then it drags the map; two-finger pinch
      always zooms. A short hint says how when the map is not active. Zoom
      buttons (+ and −) and a "Fit the route" button sit at the top right
      of every map but the itinerary cards'. The keyboard reaches the map
      (arrows move it, + and − zoom) and each pin (Enter or Space opens its
      box); pins carry their full name for screen readers ("Stop 2 of 7:
      Oxford, 3 nights"). Plain Leaflet, no plugin.
    - **What the map shows.** Stops are numbered pins in the itinerary's
      order (the same number beside each row of the list, while reading),
      home is a ring. A pin's box has the stop's number and name, nights
      and dates, and **Open stop**; a line's box has from → to, the drive in
      the list's words and **Open leg**. A leg with a ferry or car shuttle
      train is drawn with a dotted overlay along the whole line, with one
      sentence under the map, because where on the leg the crossing lies is
      not known and no geometry is made up for it. A leg without road
      geometry stays a dashed straight line.
    - **List and map point at each other.** Pointing at or focusing a stop's
      row lights up its pin; pointing at or focusing a pin lights up its
      row. Clicking a pin scrolls the list to its row, on the wide layout
      only. On a phone each row has a pin button that scrolls up to the map
      and opens that stop's box.
    - **Cards stay light.** An itinerary card's map stays still (no
      controls, no gestures), and a click on it opens the itinerary.
    - **Browser tests.** Besides the phone (decision 37), `e2e` has a
      "desktop" project at 1280×800 with a mouse, which runs only
      `desktop.spec.ts`; the phone project skips that file.
56. **Places get stars, a region and pictures** (the owner's request).
    Stars say how much a place is wanted, regions group the places list,
    and pictures make a place recognisable at a glance. Taken on the
    owner's behalf where the request left it open:
    - **Stars:** `Place.starred` becomes `Place.stars`, 0 to 3 (3 must see,
      2 want to, 1 maybe). The migration makes a starred place 3 (a star
      meant "favourite") and the rest 0. `update_place {stars}`; for one
      release it still takes `starred`: true gives 1 star when there are
      none and keeps the stars otherwise, false removes them; with both,
      `stars` wins. Every result that had `starred` keeps it as
      `stars > 0`. `list_places` sorts by stars, then name. Summaries:
      "Gave Bath 2 stars", "Removed Bath's stars". Change-log snapshots
      keep format `v: 2`; an old place snapshot with `starred` is read as 3
      or 0, so changes from before still undo.
    - **Region and country** (`Place.region`, `Place.country`, "" when
      unknown) come from the geocoder: Nominatim's address details, where
      the region is `state` (England, Scotland, Wales, Northern Ireland in
      the UK; a French région), else province, region or state district
      (for Belgium the recorded answers give the province, "Antwerp"); openrouteservice's `macroregion`, else `region`; the
      fixture's recorded values. A new `Geocoder.reverse(lat, lon)` (zoom
      10, in English) serves places given by coordinates. A failed or empty
      lookup never fails a mutation; the place stays "" and is retried.
    - **The rule for typed values:** `Place.regionSource` says where they
      came from: "" (not looked up yet), `lookup` or `manual`. A person's
      `update_place {region, country}` makes them `manual`, and a lookup
      never writes over `manual`. Moving the place (new lat/lon) starts
      over at "" unless the same call types a region. `null` for either
      asks for a lookup again. A typed value is plain text up to 80
      characters, no list of allowed names: "Cotswolds" is a fine group.
    - **The background fill, an exception to "every mutation goes through
      the change log".** After the server listens it reads every place
      once, and after each change the places of that trip, and queues a
      reverse lookup for each place with `regionSource` "". One queue, one
      job at a time, Nominatim's 1 request a second (its limiter), never
      blocking the start. The write only lands when the place is still at
      the same coordinates and still "" (`fillRegion`), and keeps
      `updatedAt`. It writes no `Change` row and sends no change event: it
      is a data fill like a migration, done for nobody; logging it would
      fill the change list with lines nobody made and give undo steps that
      would only throw the data away. Clients still learn about it: core
      emits a separate refresh (`TripEvents.emitRefresh`), the SSE route
      sends `event: refresh`, and the web app refetches without a notice.
      A lookup that failed (the service busy or down) is not repeated at
      every read: it is due again after 10 minutes, then 20, 40 … up to 6
      hours (`RetryLater`), and the server looks at every place again each
      15 minutes for the ones that are due, so a quiet trip still gets
      them. A success, or a refresh, forgets the failures. The stdio MCP
      program does not run the queue; the server fills in what it wrote.
      Undo puts back a snapshot's region only when it came from a lookup
      or a person; a snapshot taken before the fill keeps the place's
      current values while it is at the same spot.
    - **Pictures** come from a `PlaceImageProvider` (contract above):
      `wikimedia`, `fixture` (generated SVG data URLs, never the network)
      or `none`, chosen with `IMAGES_PROVIDER`. Without it the pictures
      follow the geocoder: Nominatim or openrouteservice → wikimedia, the
      fixture → fixture, none → none; so tests and CI never go online and
      no place name goes to a new service unless places are already
      looked up online. `IMAGES_TIMEOUT_MS` (default 15 s). The start-up
      log names the provider and its hosts.
    - **The Wikimedia query:** the MediaWiki Action API (no key), three to
      five requests per place, 500 ms apart, `maxlag=5`, with the
      User-Agent `there-and-back/<version> (self-hosted holiday planner;
      https://github.com/GeertArien/there-and-back)` as Wikimedia's policy
      asks (no personal details). 1) English Wikipedia full-text search for
      the name (10 results, with coordinates, disambiguation flag and lead
      image), keeping articles within 25 km of the place and not
      disambiguation pages, preferring a title that is the name ("Bath",
      "Bath, Somerset", "Bath (city)"), else the best ranked; with none,
      the articles within 10 km of the point whose title is the name.
      2) The names of the files the article uses (`prop=images`), then the
      details (`imageinfo`: url, size, mime, extmetadata) of the likeliest
      20 by name: the lead image first, then files whose name names the
      place. Shown in that order, then the largest. 3) With fewer than 3
      from the article, Commons photos geotagged within 3 km, nearest
      first. **Kept:** files on Commons only (an answer through Wikipedia
      marks them `shared`, Wikipedia's own mostly non-free files `local`;
      through Commons its files are `local`), JPEG, PNG or WebP, not marked
      NonFree, with a licence name, at least 640×400, aspect between 1:2
      and 3:1, URLs on `upload.wikimedia.org` and a file page on Commons or
      Wikipedia, and a file name without words such as map, locator, flag,
      coat of arms, seal, emblem, logo, icon, symbol, diagram, plan,
      banner, information board, plaque or OpenBenches (some photos are
      lost to this; there are enough others). Stored: the 1280 px and
      330 px thumbnails (Wikimedia's standard widths; others answer 400),
      built on `upload.wikimedia.org` from the original's URL without the
      `?utm_source=…` query the API adds (the files load the same without
      it, and a stored URL should not carry tracking); size, title, author
      (HTML stripped), licence and its URL, and the file page, which the
      web app links as the attribution its licences ask for. The browser
      needs `upload.wikimedia.org`.
    - **"Not now" from Wikimedia:** HTTP 429 from its edge (with
      Retry-After, often 10 to 40 s for a shared address), `maxlag`, and
      "search is too busy" (`cirrussearch-too-busy-error`, an HTTP 200
      answer). A 429 is waited out as for the geocoders (up to 5 times,
      after its Retry-After); the API's busy answers up to 3 times, after
      the Retry-After it sends or 5, 10, 20 s. A Retry-After over about a
      minute is not waited for. Still busy: the lookup fails as
      unavailable, which is never cached as "no pictures" and is tried
      again later, like a region lookup (10 minutes, doubling up to 6
      hours, picked up by the 15-minute scan).
    - **Checked against the live service** (December 2026). The first
      version, written while Wikimedia was blocked from where it was
      built, found nothing: 429s and "too busy" were not retried; Commons
      files asked through Commons are `local`, so every nearby photo was
      dropped; the original URLs now carry a `utm` query and `thumburl`
      points at `thumb.wikimedia.org`, so every article picture failed the
      URL check; and `generator=images` returns at most 50 files by name,
      which loses the lead image of a long article (Edinburgh's is the 76th
      of 92). The tests now read real answers recorded by
      `scripts/record-image-fixtures.ts` (`pnpm --filter
      @there-and-back/core images:record-fixtures`); the provider's
      `version` is 2, so answers cached by the first one are looked up
      again.
    - **The cache** (`PlaceImageCache`) is keyed like the leg cache:
      provider, place name (lower case) and coordinates rounded to 3
      decimals, so a place in two trips is looked up once and a rename or
      move looks again. It is global, not per trip, and holds only what the
      provider said about a public place name; the access checks of
      decision 51 still apply to every tool that reads it. Kept 90 days, an
      empty answer 7 days, and a provider `version` bump makes every entry
      old. A failure is not cached. Nothing about it is in the change log.
    - **Reads never wait.** A read shows what the cache has, says
      `imagesPending: true` for a place with no or old pictures, and queues
      the lookup on the same background queue as the regions; when it
      lands, every trip that waited gets a refresh event.
      `refresh_place_images {placeId}` forgets the cached answer and looks
      again (a REST POST, so `mutates`, but no change: it changes the
      cache, not the trip).
    - **The stored choice** is per place and goes through the change log:
      `update_place {coverImageUrl, hiddenImageUrls}`. Each URL must be one
      the cache offered for that place (or one already hidden); a hidden
      picture cannot be the cover. So the assistant, or a page it read,
      cannot put an arbitrary URL in front of the people's browser: it can
      only pick among the provider's answers.
    - **Where pictures appear** (derived, never stored): `get_place.images`
      (shown, cover first) and `hiddenImages`; `list_places[].image`; per
      stop `image` and per itinerary `images` (each place once, route
      order) in `get_itinerary`; 3 of those in a compact itinerary; and a
      trip's `cover` in `list_trips` and `get_trip` (up to 4: the chosen
      itinerary's places, else the places with stars, else any).
    - **Assistant:** the tool descriptions give the star scale in one line
      and ask to group places by region (and country when there are
      several) when listing them; the flows prefer places with the most
      stars and name the ones with stars that were left out. The in-app
      assistant reads results without the picture fields (`image`,
      `images`, `cover`, `hiddenImages`), except from `get_place`,
      `update_place` and `refresh_place_images`: with real Wikimedia URLs a
      13-stop `get_itinerary` grew from about 10 000 to 26 000 characters,
      past the 20 000 the assistant is shown, for nothing the model uses.
      REST and MCP clients get the whole result.
    - **Background writes** (the region fill, the picture cache) go through
      the store's transaction queue like every other write: a write beside
      an open SQLite transaction can deadlock with it until Prisma's
      timeout, which the browser tests showed.
57. **Stars, groups and pictures in the web app** (the owner's requests,
    on top of decision 56; core, MCP and the server are unchanged). Taken
    on the owner's behalf:
    - **Three stars, one control.** Where stars can be changed (a row of
      Places, a place's page) they are a radio group named "Stars for
      Bath", each star labelled with its meaning ("2 stars: want to"). A
      tap on the n-th star sets n; a tap on the current number clears
      them. Tab reaches the group once; the arrow keys, Home, End and 0–3
      pick a number at once and save it when they pause for 0.7 s or focus
      leaves, so going from 0 to 3 is one change, not three; Enter or
      Space saves at once. The new number shows straight away and the
      notice has Undo ("Gave Bath 2 stars.", "Removed Bath's stars.", the
      change log's words). Star changes run one after the other, so quick
      taps reach the server in order. The web app no longer sends
      `starred`. Where stars cannot be changed (an itinerary's stops and
      cards, a stop's page) they are as many small stars after the name,
      read as "(2 stars: want to)". The meaning is said once on Places
      ("3 stars: must see · 2: want to · 1: maybe"), as a word beside the
      stars on a place's page, and in each star's tooltip; not on every
      row.
    - **Groups on Places.** By region by default: a quiet heading per
      region, regions in alphabetical order, the places most stars first,
      then by name. When the trip's places are in more than one country,
      the country follows each region's name in the heading ("Limburg
      Belgium", "Limburg Netherlands" stay apart) and the groups go by
      country first; a place in a known country without a region goes
      under the country's name. Places nobody could place come last under
      "Elsewhere". Without any region in one country there is nothing to
      group: one list without headings and no choice offered. "By stars"
      is one flat list, three stars first. The choice is two small
      buttons above the list, remembered per device in `localStorage`
      (`there-and-back.places-view`); by region until changed. The list
      orders itself (`lib/place-groups.ts`), so it no longer depends on
      the server's order. Pointing at a heading lights up its places' pins
      on the map beside the list (the map's `highlight` takes several
      keys). The place's page shows "Wales · United Kingdom" under the
      name; tapping it opens a small sheet to type a region (any name, up
      to 80 characters) or **Look it up again** (`region: null`). The
      country is not edited by hand: nobody asked, and it comes right
      from the lookup. The itinerary page does not repeat the region per
      stop: the rows already carry a number, a picture, the name, stars,
      dates and nights.
    - **Pictures, one way of loading them.** Every picture goes through
      one component: `loading="lazy"` (the first slide of a slideshow is
      eager), `decoding="async"`, `referrerpolicy="no-referrer"`, width
      and height or a fixed frame so nothing moves when it arrives, and a
      picture that fails to load removes its frame instead of showing a
      broken icon. Small sizes use `thumbUrl`, the slideshow and the large
      view `url`. Nothing advances by itself, so reduced motion needs no
      special case beyond scrolling without smooth animation. No new
      dependency: the slideshow and the strip are CSS scroll snapping.
    - **Attribution is never dropped.** The place's slideshow, the stop's
      cover and the large view always show "Author, Licence" under the
      picture, the author linking to the picture's page on Wikimedia and
      the licence to its text. The Brief's band has "Picture credits",
      folded (four credits in a row outweighed the pictures), with the
      same links. Small pictures (rows, cards, the strip, the trips list,
      map boxes) carry the credit in their tooltip; the full line is one
      tap away on the place's page. Links to Wikimedia open in a new tab
      without a referrer.
    - **Where pictures are.** A place's page: a slideshow above the name
      (3:2, at most 26 rem tall; swipe, arrows on the picture, arrow keys
      when it has focus, a "2 / 4" counter), a tap opens a larger view in
      a dialog (no lightbox library). Its **…** menu on the picture: Use
      as cover (not for the cover itself), Hide this picture (hiding the
      cover also gives the cover back to the next picture), Hidden
      pictures (n), which lists them with Show again, and Look for
      pictures again. While pictures are pending and there are none, a
      muted frame says "Looking for pictures of Bath…"; with none, no
      frame at all, and the menu moves next to the stars. Hide, cover and
      show go through `update_place` with Undo; looking again changes no
      plan, so its notice has no Undo. The Places list and an itinerary's
      stop rows (while reading) have a small square picture before the
      name; when some have one, the others keep a quiet empty square so
      the names stay in line. An itinerary's page has a strip of its
      places (route order, each named and opening its stop) between the
      header and the list; on the wide layout it spans both columns, so
      the map keeps its full height beside the list and still starts in
      the window at 1280×800. An itinerary card has up to three pictures
      in a column beside its map, the same height as the map, so the card
      grows no taller. The trips list has a band of up to four (the
      trip's `cover`) above each trip's name, the Brief the same band
      larger; without pictures both look as before. A stop's page shows
      its place's cover; a stop's box on the map shows it too, at a fixed
      size.
58. **Assistant conversations are stored, shared and aware of the page**
    (the owner: "It would be nice that AI assistant chats would be saved
    in the app, and that it is context aware… multiple conversations…
    clear and compact buttons… the conversations should support multiple
    users"; for places, "we want to search for specific places to eat or
    visit in that place. Or figure out public transport"). Taken on the
    owner's behalf:
    - **Stored in the database, per trip, shared.** `Conversation` and
      `ConversationMessage` (see the data model). A conversation belongs
      to a trip and every member can list, read, continue, rename and
      delete it, as with the trip's data; the central access rule decides
      (`not_found` for anyone else). It may be about the trip, an
      itinerary or a place (its subject: a label, and one line in the
      prompt's tail). Conversations are not trip data: not in the change
      log, not undoable, no change notices; deleting one keeps the
      changes the assistant made. They are routes, not tools: no LLM can
      list, read or delete them.
    - **The history is rebuilt from the database alone.** Each person's
      message is stored with the exact provider-neutral message the model
      got (context note included); each answer with the model's messages
      (tool calls and their results, as capped by the loop) and, apart,
      what is shown (text, tools used, changes; Undo state is read from
      the change log). An answer is saved as it streams, only up to a
      point where every tool call has its result; a run stopped between
      two calls gets a "not run" result for the calls that never ran, so
      the ones that did stay in the history. An answer that did not end
      on a plain reply (stopped, failed, or left `running` by a crash,
      which reads as interrupted) is followed by a short fixed marker
      when the history is rebuilt, so turns always alternate. The
      provider's opaque record of a turn is stored with it (it is the
      model's own output, never a key). The model's history for a run is
      the latest summary plus every message after it.
    - **Limits, with sentences that say what to do:** 8,000 characters per
      message, 120 per title, 200 conversations per trip, 2,000 messages
      per conversation, 100,000 characters of shown text per answer, and a
      stored tool result capped again at 22,000 characters (the loop
      already caps at 20,000).
    - **One run at a time per conversation**, held in the server's memory:
      a second send, a delete or a compaction meanwhile answers 409
      (`reason: "busy"`). A new conversation is titled from the first ~60
      characters of its first message, without asking the model.
    - **Context.** The chat sends `context: {view, itineraryId?, placeId?,
      stopId?, legIndex?}`. Core checks every id against the trip (another
      trip's, or a stop outside the named itinerary, is dropped), stores
      the result with the message and gives the model a short note between
      `<context>` tags with that message only. The system prompt and its
      cacheable part stay the same whatever page is open; the
      conversation's subject is one line in the uncached tail.
    - **Places research.** The prompt tells the assistant to look for
      specific places to eat, things to see and do, and public transport
      with a web search when one is available; to save what people choose
      as ideas with the source's link and a kind; and never to invent
      opening hours, prices or timetables. Ideas get `kind`
      (`see` | `eat` | `do` | `transport` | `other`, default `other`;
      existing ideas and old snapshots read as `other`). Local transport
      is not planned as legs (stops, not days): it goes into ideas of kind
      `transport`.
    - **Compaction.** The provider writes a summary (a fixed prompt, no
      tools, the transcript with tool results marked as data), stored as a
      `summary` message after the last one; the model then reads it in
      place of everything before it, and the thread still shows it all.
      Automatically before a message once the history passes 120,000
      characters (six times the loop's tool result cap: long enough that
      it is rare, well inside every provider's context), and on request
      (`POST /api/conversations/:id/compact`). A provider failure leaves
      everything as it was and the conversation carries on in full; the
      chat says so in one sentence.
    - **Live.** The trip's stream carries `event: conversation`
      `{tripId, conversationId, kind, by}` (`created`, `message`,
      `renamed`, `deleted`, `busy`, `idle`); it never makes a change
      notice. The in-memory store and `DELETE /api/chat/:id` are gone.
    - **The web app keeps its one panel.** It opens the conversation this
      tab used, else the trip's latest; "New conversation" starts a fresh
      one and leaves the old one on the server. A list of conversations,
      renaming, deleting and a compact button are for the web task.
59. **Chosen connections: a ferry, car train, flight, train or coach the
    people pick** (the owner's request). The owner wants to go from Antwerp
    to Newcastle on the overnight DFDS ferry IJmuiden – Newcastle and come
    home on the P&O ferry Hull – Rotterdam. The routing service always
    sends that drive through the Channel Tunnel (8 h 48 of driving on the
    recorded route). A port cannot be a stop either, since every stop has a
    night. So an itinerary can now hold **connections** next to its stops.
    "Crossing" keeps its meaning from decision 47: what the routing service
    finds inside a road leg. A chosen connection is never listed in
    `crossings`. Taken on the owner's behalf:
    - **Model.** A new `Connection` table: itinerary, position, departure
      and arrival place (`fromPlaceId`, `toPlaceId`), `mode` (`ferry`,
      `car_train`, `flight`, `train`, `coach`, `other`), name (operator and
      route), `durationMinutes`, `nightsOnBoard`, `link` and `note`.
      `carriesCar` is derived: true for `ferry` and `car_train`. The ends
      are places of the trip, found or created like a stop's place
      (decision 48), so a terminal shows in Places. While a connection uses
      a place, the place cannot be deleted (`usedIn` lists it with
      `as: "port"`; `usedAsPort` lets clients mark it quietly). The
      migration only adds the table: no data moves and stops are untouched.
    - **The duration is entered, not routed.** This is the one exception to
      "distances and durations come from the routing service". No routing
      service can route a ferry timetable or a flight. The duration comes
      from the operator's or carrier's published timetable, with the page as
      the link, and is never guessed. A connection without one, or with 0,
      gets a `connection_duration_missing` warning. Its distance is the
      great-circle distance between the two ends, marked approximate
      (`distanceApproximate`, `distanceSource: "great-circle"`). A
      connection from a place to the same place is refused at input
      (`invalid_input`); no validator is needed for it.
    - **One order for stops and connections.** Both tables keep their
      `position`, and together the positions are one dense sequence
      0..n-1. Every mutation rebuilds that sequence and writes it back
      within its change, so no table holds the order for the other. That
      kept the migration free of data changes and left stops and their ids
      as they were. On a tie, which only a hand-edited database could have,
      the stop comes first. `position` in `add_stop`, `move_stop`,
      `add_connection` and `move_connection` counts both kinds.
      `afterStopId` and `beforeStopId` place a connection next to a stop.
      `add_stop` without a position goes right after the last stop, not at
      the very end, so a new stop never lands after the ferry home. Items
      keep their ids when moved.
    - **Legs.** The route is origin → items → origin. A connection is one
      leg (`type: "connection"`, no driving, no geometry, no crossings),
      with a road leg to its departure point and one from its arrival
      point. A road leg next to a connection is left out when its two ends
      are the same place or the same coordinates: a stop at the terminal,
      home at the port, or two connections in a row through one port. In
      that case the connection's leg carries the stop's id, so the night
      there still ends the day. Legs between two stops are never left out,
      as before. Leg indexes count every leg in route order. Road legs that
      follow each other are asked for in one call, as before. Without
      connections, the legs, figures, violations and summary are exactly
      what they were (pinned by `itinerary-baseline.sqlite.test.ts`); the
      only changes are new fields.
    - **Nights and dates.** Total nights = nights at stops + nights on
      board. `nights_total_mismatch` counts both and, when there are nights
      on board, names them (`details.nightsAtStops`,
      `details.nightsOnBoard`). The message without them is as before.
      Dates walk the sequence: a connection departs on the date it is
      reached and arrives `nightsOnBoard` days later.
    - **The driving limit is per travel day.** Days are built by walking
      the legs in order:
      - A leg that arrives at a stop ends the day, since the night is
        spent there.
      - A road leg that arrives home ends the day.
      - An overnight connection (nightsOnBoard > 0) ends the day before it
        and is not part of either day.
      - A daytime connection joins the day it is on, with its time
        recorded but not counted as driving.
      The day's driving is the sum of its road legs' driving (a leg with
      unknown crossings counts its whole duration, as in decision 47), and
      `leg_too_long` compares that with the limit. A day with one road leg
      gives exactly the old violation. A day of several road legs gives one
      violation that names all its legs (`details.legIndexes`), with
      `legIndex` = the day's first leg, the time of the connections in
      between, and a hint to choose an overnight connection. Without
      connections every road leg is a day of its own, so nothing changes.
      `summary.drivingDays` and `summary.longestDrive` show the days.
      `longestLeg` stays for one release as the longest day in the old
      shape: index = its first road leg.
    - **Flights, trains and coaches.** The car does not go with them; the
      drives to the departure point and from the arrival point are still
      driving, and no car hire is modelled. The tool description says so.
      Getting around within a stop (tram, bus, taxi, metro) is not a
      connection and is not modelled; tips for it go in a place's ideas.
      The assistant's prompt says the same.
    - **Elsewhere.** Validators: `leg_unroutable` looks at road legs only,
      and a road leg to a port that cannot be routed is reported like any
      other. `bookAhead` lists every connection (with its link and
      departure date) between the ideas, in route order. Totals keep
      driving, found crossings and chosen connections apart
      (`totalConnectionMinutes`, `connectionsCount`, `nightsOnBoard`);
      driving never includes a connection, while the door-to-door totals
      include everything. Change snapshots carry connections (still
      `v: 2`; a snapshot without them means none, so older changes still
      undo). Connection ends follow the place-scope rule of decision 48.
      `copy_itinerary` copies connections and `create_itinerary` takes
      them. Access checks know `connectionId`, `afterStopId` and
      `beforeStopId`. The flows (`generate_options`, `mix_options`) and
      the prompt add a connection when the people want a particular one,
      take the timetable's duration with its link, then read the
      violations and the night total and say what changed.
    - **Fixtures.** The UK fixture gained the terminals (IJmuiden, North
      Shields, Hull, Rotterdam Europoort) and their drives, recorded with
      `record-geo-fixtures.ts --add` from the public OSRM and Nominatim
      servers, so tests never touch the network.
    - **For the screens to come.** The web app compiles and shows a port
      use on a place's page, but it does not show connections yet. Its
      drag-to-reorder sends stop-only positions. That is right while an
      itinerary has no connections; the screens task must switch it to
      combined positions, or to `afterStopId`/`beforeStopId`.

60. **Chosen connections in the web app** (on top of decision 59; core,
    MCP and the server are unchanged). Taken on the owner's behalf:
    - **One order to edit.** The itinerary page edits the `items` order:
      stops and connections are both dragged, and both have Move up and
      Move down. A position counts stops and connections together, as
      `move_stop` and `move_connection` take it, and the page works out the
      local order with the server's rule (take out, put back at that
      index), so what shows while a move is on its way is what the server
      answers. The notice still numbers stops among the stops ("Moved York
      to stop 5."). An itinerary without connections behaves as before.
      This settles "For the screens to come" in decision 59.
    - **A connection is a row of its own.** Between the stops, in a quiet
      band with a thin blue rule on its left: travelling, not staying. It
      has the mode's icon and word ("Ferry", "Car shuttle train",
      "Flight", "Train", "Coach"), the name (a link to its leg's page),
      "IJmuiden ferry terminal → North Shields ferry terminal", the
      duration always marked "as entered" (or "duration not known yet"),
      the nights on board, the date (from and to when it arrives another
      day) and the operator's link. No number and no stepper: nights on
      board are changed with Edit. The road legs before and after it are
      ordinary leg lines, and never include the connection. All its words
      come from `lib/travel.ts`.
    - **Totals.** "12 of 12 nights, 2 of them on board". Driving, found
      crossings and chosen connections are separate rows ("2 connections
      28 h 15 · about 847 km"); the total row leaves "as entered" to the
      rows above it so the label fits on a phone. Door to door says
      "about" when it includes a connection's straight-line distance.
      With connections the longest is a "Longest driving day" from
      `summary.longestDrive`, with "over 2 legs" when a day has several;
      without them it reads as before ("Longest drive: …").
    - **Adding and editing.** "Add a connection" sits next to "Add a
      stop". The sheet asks how (ferry first), from and to, a name, the
      duration in hours and minutes ("from the operator's timetable";
      empty is allowed and gives the calm warning), nights on board (a
      stepper from 0), link, note, and where in the route: at the end (the
      way home) by default, at the start, or after a stop. An end is one of
      the trip's places (suggested while typing; with nothing typed, the
      ports it already has) or a typed name that is looked up, with the
      same "which one?" step as adding a stop. Editing sends only what
      changed and keeps the connection's place in the route. Remove asks
      first; every change has Undo.
    - **On the map.** A connection is drawn as a line between its two ends,
      in its own blue with long dashes (a flight: a dotted, gently bent
      arc), never like a road or a found crossing. Its ends get small
      diamond markers, without numbers, left out where a stop or the
      origin already stands. A click on the line opens a popup (mode,
      name, from → to, duration, nights on board, "Open leg"). Pointing at
      the row lights the line and its ends; pointing at the line lights
      the row. The ends count for fitting the map, and the cards' still
      maps draw the line too. A sentence under the itinerary's map says
      what the blue dashed line is.
    - **Its leg page** says the mode and name, the duration as entered,
      "about 487 km in a straight line", the nights on board and dates,
      the link and the note, and why it does not count towards the limit.
      A road leg that is part of a travel day of several legs is measured
      with the whole day, and its sentence says so.
    - **Violations.** A day over the limit across several legs is one
      sentence ("Antwerp to Newcastle is one travel day (legs 1 and 3,
      with ferry … in between): 4 h 30 driving in all, longer than …"),
      shown with the stop the day ends at. A road leg to a port shows on
      the connection's row, as does "No duration yet: take it from the
      operator's timetable and add it with Edit."
    - **Ports and stations.** A place that is only a connection's end is
      listed last on Places under "Ports and stations", in both views,
      with "Ferry port for DFDS IJmuiden – Newcastle in “By ferry”"
      instead of the itineraries it is in; its stars stay faint until
      pointed at or focused. Its region does not add headings or a
      country to the places to visit. A place's page lists the same uses,
      each a link to the connection's leg, and a stop at a terminal says
      it is also the port. A use does not carry the mode, so the pages
      read it from the trip's itineraries and say "Port or station" until
      they are loaded.
    - **Book ahead** lists the connections between the stops' ideas, in
      route order: mode and name (a link to the leg), from → to and the
      date, and the operator's link.
61. **Conversations in the web app** (follows 58: the list, renaming,
    deleting and compacting were left for the web app). Taken on the
    owner's behalf:
    - **One panel, two views.** The assistant's panel shows either the
      open conversation or the list of conversations, on a phone and
      beside the page on a laptop alike; there is no second column. The
      header holds the open conversation's title and subject ("About
      Bath"), and four quiet icon buttons: Conversations, New
      conversation, a menu (Rename…, Summarise older messages, Delete…)
      and Close. No badges or unread counts.
    - **The list.** Newest first, each row with its title, subject, who
      started it, and when it was last used, or "answering…" while the
      assistant is busy in it. On a place or itinerary page the
      conversations about it come first under "About X", then "Other
      conversations". A stop page counts as its place, a leg as its
      itinerary. While an answer is running, switching waits until it
      has finished.
    - **Which conversation opens** when the panel opens. First the one
      the person picked (or started) during this visit, meaning in this
      tab since it opened the trip; a reload forgets the pick, except a
      new conversation still being written. Then, on a place or
      itinerary page, the newest about it, or the one this device had
      open if that one is about it. Then the one this device had open,
      if it still exists; then the trip's latest; otherwise a new one.
      "This device" is localStorage, per trip
      (`there-and-back.conversation.<tripId>`), so two people, or one
      person on a phone and a laptop, each come back to their own.
      Moving between pages with the panel open keeps the conversation.
    - **Starting one.** "New conversation" (also what clearing means)
      starts a trip-wide one; on a place or itinerary page the list also
      offers "New conversation about Bath" / "…about this itinerary". A
      place page has a quiet "Ask the assistant about Bath" under its
      ideas. Nothing is stored until the first message: the web app then
      creates the conversation with its subject and a title (the
      starter's, or the first words of the message, as the server would
      name it), and sends the message into it. The flows (interview,
      options, mix) stay for trip-wide conversations; a new place
      conversation offers three starters instead: places to eat, things
      to see and do, public transport.
    - **Rename and delete** are open to every member, as on the server.
      Delete asks first and says it cannot be undone, is removed for
      everyone, and that the changes made stay. **Summarise older
      messages** says in one line what it does; "busy" and "not
      available" come back as one plain sentence and change nothing.
    - **The thread.** Names show on messages when the trip has more than
      one member, and always on someone else's; the time shows on a tap.
      A summary is a thin line ("Older messages above are summarised for
      the assistant"). An answer that failed or stopped half way says so
      calmly with "Ask again", which resends the question. Older
      messages load with "Show earlier messages"; the thread stays at
      the bottom unless the person scrolled up.
    - **Shared use.** The list and the open thread follow the live
      `conversation` events. While someone else's question is being
      answered the panel says "Ann is asking the assistant; you can
      send once it has finished" and Send waits; a 409 from the server
      says the same. If another member renames the open conversation
      the header changes; if they delete it, the list opens with one
      sentence saying who deleted it.
    - **"Looking at: Bath"** above the message box says what the
      assistant is told about the page, so the context is never a
      surprise.
    - **Idea kinds** group ideas under Eat, See, Do, Getting around and
      Other, in that order, on the place page and the stop page; headings
      only appear once an idea has a kind other than Other. The idea form
      has a Kind selector, default Other.
