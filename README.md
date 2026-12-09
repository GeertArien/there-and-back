# There & Back

A small self-hosted holiday planner for two people. A trip is a route of
overnight stops ("2 nights here, 3 nights there") that starts and ends at
home. There are no day schedules: a plan is the stops, the nights at each and
the drives between them.

Plans are mostly made and changed by an AI assistant through tools: the
assistant in the web app, or any MCP client (Claude Desktop, Claude Code, …).
Ask it to interview you for a brief, draw up a few options and mix the parts
you like into a new one, then choose in the web app. Every change is logged and can be undone.
Distances and driving times always come from a routing service, never from
the model. It runs as one Docker container on a private network.

## Architecture

```
apps/server    Fastify: REST API and /api/mcp from the tool registry, live events and chat (SSE); serves the web app
apps/web       The web app: React + Vite + Tailwind + shadcn/ui, made for phones first
packages/core  Prisma schema, repositories, services, geo, the tool registry, the flows, AI, tool servers
packages/mcp   Thin MCP adapter over core's registry; also a stdio program
e2e            Browser tests (Playwright) against the built app
```

All business logic lives in `packages/core`. Every capability is one entry in
its tool registry, and REST, MCP and the in-app assistant all serve that same
registry. Legs, dates, totals and violations are worked out on every read,
never stored. The data is one SQLite file. Design notes and decisions are in
[`docs/decisions.md`](docs/decisions.md).

## Quick start (Docker Compose)

### With the published image

Make a folder with this `docker-compose.yml`:

```yaml
services:
  app:
    image: ghcr.io/geertarien/there-and-back:latest
    container_name: there-and-back
    ports:
      - "3000:3000"
    environment:
      API_AUTH_TOKEN: "${API_AUTH_TOKEN:-}"
      SECRETS_KEY: "${SECRETS_KEY:-}"
      ORS_API_KEY: "${ORS_API_KEY:-}"
    volumes:
      - there-and-back-data:/data
    restart: unless-stopped

volumes:
  there-and-back-data:
```

and a `.env` next to it:

```bash
API_AUTH_TOKEN=<a long random value, e.g. from: openssl rand -hex 32>
SECRETS_KEY=<from: openssl rand -base64 32>
ORS_API_KEY=<your openrouteservice key>
```

`SECRETS_KEY` is the secret the AI provider keys you save in the app are
encrypted with. **Keep a copy apart from your database backups** (a password
manager): a backup together with its secret protects nothing. If you lose it,
nothing else breaks: type the keys again in Settings → AI.

Then:

```bash
docker compose up -d
curl http://localhost:3000/api/health
```

Open <http://localhost:3000> for the web app, and add the assistant's AI
provider under Settings (the gear in a trip's header or on the trips list) →
AI; see [The assistant](#the-assistant). The database lives in the
`there-and-back-data` volume; migrations run on every start. Add any other
variable from the table below to `environment:` in the same way.

### Building it yourself

```bash
git clone https://github.com/GeertArien/there-and-back.git
cd there-and-back
cp .env.example .env          # then set API_AUTH_TOKEN, SECRETS_KEY and the geo settings
docker compose up -d --build
```

The repository's `docker-compose.yml` passes through every setting you are
likely to need.

To try it without any key, use the recorded fixture answers (UK places and
Antwerp only):

```bash
ROUTING_PROVIDER=fixture GEOCODING_PROVIDER=fixture docker compose up -d --build
```

## The web app

The server serves the web app at `/`, made for a phone first. In sign-in
mode it starts with a Sign in button, and Settings shows who is signed in
with Sign out, your personal access tokens instead of the shared token, and
the AI and tool server settings (to read only, unless you are an admin). Otherwise, on first use it
asks for your name (it goes with every change you make) and, when the server
has one, the access token; both stay on that device. Change them later on
the **Settings** page (the gear in a trip's header or on the trips list),
which also holds the AI and tool server settings. A wrong token is refused there, before it
is saved.

A trip has one view for now, **Route**, so there is no row of view tabs:
under the trip's name are its three tabs, and a page per itinerary, per
stop, per leg and per place:

- **Brief**: what you want from the trip (origin, nights, longest drive per
  leg, pace, interests), to read or edit.
- **Itineraries**: the itineraries one above the other (two or three across
  on a wide screen), each a read-only
  summary with its stops and dates, driving time and distance (ferries and
  car shuttle trains on a line of their own, chosen connections on another,
  then door to door), the nights with those on board, the longest drive (or
  driving day), a small map and what is wrong with it in plain sentences.
  Copy, rename, delete, or choose the one you will travel. The old
  addresses (`…/route/options`, `…/route/compare`, `…/route/mix`) lead here.
- **Places**: every place of the trip, grouped under quiet headings by
  region ("Wales", "Scotland"; with the country next to each region when
  the trip crosses a border), most stars first within each, or **By
  stars** as one list (the choice is remembered on each device). Each row
  has the place's picture, the itineraries it is used in, how many ideas
  and comments it has, and three stars to tap: 3 must see, 2 want to, 1
  maybe; tap the current number again to clear it. Places no itinerary
  uses stay listed. Terminals, stations and airports used only by a
  connection come last, under "Ports and stations". **Add a place** adds
  one by name.
- **An itinerary's page** (tap its name, or **Edit stops**): the detailed
  overview of one itinerary, with a larger map and its stops as one list from
  home and back, the drive between each pair, nights, dates and totals. Tap
  a stop for its page, a drive for the leg's page. **Edit stops** adds a
  handle to drag a stop up or down (its menu has Move up and Move down),
  − and + for nights, Remove, Edit name and description, and **Add a stop**.
  A chosen connection (a ferry, car shuttle train, flight, train or coach)
  is a row of its own between the stops, with its time as entered from the
  operator's timetable, its nights on board, dates and link; it moves like
  a stop, and **Add a connection** (next to **Add a stop**) adds one at the
  start, at the end or after a stop. Its menu has Edit connection and
  Remove. Every change shows a notice with Undo. Mixing stops from two
  itineraries is the assistant's job (**Mix options**), not a screen.
- **A stop's page**: its position, nights and dates, the legs arriving and
  leaving, what in the itinerary has to be booked ahead, and its place to
  read (description, map, ideas, number of comments) with **Open place**.
- **A place's page**: where a place is changed. A place (its name,
  description, stars, region, pictures, ideas and comments) is shared by
  every itinerary that uses it, and the page says so: renaming moves it in
  all of them. Its pictures are a slideshow at the top (swipe, or the
  arrows), always with who made the shown one and its licence, linked to
  its page; a tap opens it larger. The picture's menu chooses the cover,
  hides a picture (and shows hidden ones again) and looks for pictures
  again. The region can be typed (any name, e.g. "Cotswolds") or looked
  up again. It lists
  the itineraries that use it, with their nights; comments show who wrote
  them and when. A place that is a connection's port or station says so,
  with a link to the connection. A place can be deleted once no itinerary
  uses it.
- **A leg's page**: from where to where, the driving, each ferry or car
  shuttle train and the time door to door, the brief's limit measured on
  the driving only (on the whole travel day when the drive to a port, a
  daytime connection and the drive on share one), a map, and the previous
  and next legs. A connection's leg shows its time as entered, its distance
  in a straight line, nights on board, dates, link and note.
- **To book ahead** (from an itinerary's page): the ideas marked to book,
  per stop, with the connections between them in route order.

**Pictures** (see [Pictures of places](#pictures-of-places)) show
wherever they help recognise a place, and nowhere they get in the way: a
band of up to four on each trip in the trips list and on its Brief, up to
three beside each itinerary card's map, a strip of the places at the top of
an itinerary's page with a small one per stop, the cover on a stop's page
and in a pin's box on the map. Nothing moves by itself; a place without
pictures simply has none.

**Maps.** The maps on these pages can be moved and zoomed: + and −, a
button that fits the whole route again, dragging and pinching. Stops are
numbered pins in the order of the list, home is a ring, and a leg with a
ferry or car shuttle train is dotted. A chosen connection is a blue dashed
line straight between its two ends (a flight a dotted arc), with small
diamonds at the ends. A pin opens a box with the stop's nights and a link
to its page; a line opens one with the leg's drive (or the connection's
time and nights on board) and a link to the leg. So that a map never traps the page's scrolling, the scroll
wheel (and one finger on a phone) scrolls the page until you click or tap
the map; Ctrl with the wheel and pinching always zoom. With the keyboard,
Tab reaches the map (arrows move it, + and − zoom) and each pin. The small
maps on the Itineraries cards stay still and open their itinerary.

**On a wide screen** (from about 1024 px) the pages use the width: an
itinerary's stops sit beside its map, which stays in view while the list
scrolls; pointing at a stop lights up its pin and the other way round, and
clicking a pin scrolls the list to it (on a phone each stop has a pin
button that shows it on the map instead). Places, a place, a stop and a
leg also put their map beside the text. The trips list, Brief, Settings and
Sharing stay one centred column. The assistant opens as a panel on the
right, and the page beside it stays usable.

The **Assistant** button in the header opens the chat. It starts the brief
interview, generates options or mixes them, and answers anything else about
the trip with the same tools as an MCP client. Every change it makes is
listed with an Undo button. Without an AI provider it says so; everything
else still works. **Mix options** (or just asking, "the first half of A with
the Wales part of B") makes one new itinerary from copies of the stops you
name, with their ideas, and leaves the originals untouched.

**Conversations** are saved and shared by everyone on the trip. The button
at the top left of the panel lists them, newest first, with who started
each and when it was last used; on a place or itinerary page the ones about
it come first. **New conversation** starts a fresh one; a place page has
**Ask the assistant about …** under its ideas, with starters for places to
eat, things to see and do, and public transport. The panel opens the
conversation this device had open, or on a place or itinerary page the
newest one about it. "Looking at: …" above the message box says which page
the assistant is told about. The menu renames, deletes (for everyone, after
asking) or summarises older messages so the assistant reads less. While
someone else's question is being answered, the panel says so and Send waits.
Ideas are grouped by kind: Eat, See, Do, Getting around, Other.

**Live updates**: what one of you changes (or the assistant, or an MCP
client) shows on the other's screen within a second or two, with a short
notice. This uses a server-sent events stream, `/api/events`; behind a
reverse proxy it must not be buffered (see
[Behind a reverse proxy](#behind-a-reverse-proxy)).

## Configuration

The server is configured with environment variables; `.env.example` has the
same list with comments. The assistant's AI provider and its tool servers are
not: they are set in the app, under Settings → AI and Settings → Tool servers
(see [The assistant](#the-assistant) and [Tool servers](#tool-servers)).

| Variable | Default | What it does |
| --- | --- | --- |
| `DATABASE_URL` | image: `file:/data/there-and-back.db` | Prisma connection string. SQLite; a relative path is resolved from `packages/core/prisma`. |
| `PORT` / `HOST` | `3000` / `0.0.0.0` | Where the server listens. |
| `NODE_ENV` | image: `production` | `production` logs warnings and errors only; otherwise every request too. |
| `WEB_DIST_PATH` | `apps/web/dist` | Where the built web app is. |
| `API_AUTH_TOKEN` | empty | The shared bearer token for the API and `/api/mcp` (single-user mode). Empty: everything is open, only for your own machine. |
| `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `APP_URL`, `OIDC_ALLOWED_GROUP`, `OIDC_ADMIN_GROUP` | empty | Sign-in mode; see [Users and sign-in](#users-and-sign-in). |
| `ROUTING_PROVIDER` | `openrouteservice` if `ORS_API_KEY` is set, else `none` | `openrouteservice`, `osrm`, `fixture` or `none`. |
| `GEOCODING_PROVIDER` | same rule | `openrouteservice`, `nominatim`, `fixture` or `none`. |
| `ORS_API_KEY` | empty | openrouteservice API key. |
| `ORS_BASE_URL` | `https://api.openrouteservice.org` | Only for a self-hosted openrouteservice. |
| `OSRM_BASE_URL` | empty | OSRM server, required for `ROUTING_PROVIDER=osrm`. |
| `NOMINATIM_BASE_URL` | `https://nominatim.openstreetmap.org` | Nominatim server for `GEOCODING_PROVIDER=nominatim`. |
| `NOMINATIM_USER_AGENT` | `there-and-back (…)` | The User-Agent sent to Nominatim; the public server wants one naming the application. |
| `GEO_FIXTURE_PATH` | the shipped UK fixture | Recorded answers for the `fixture` providers. |
| `GEO_TIMEOUT_MS` | `15000` | Timeout per routing or geocoding request. |
| `GEO_CONCURRENCY` | `2` | How many legs are fetched at once. |
| `IMAGES_PROVIDER` | follows the geocoder: `wikimedia` with `nominatim` or `openrouteservice`, `fixture` with `fixture`, else `none` | Where pictures of places come from: `wikimedia`, `fixture` or `none`. See [Pictures of places](#pictures-of-places). |
| `IMAGES_TIMEOUT_MS` | `15000` | Timeout per picture request. |
| `SECRETS_KEY` | empty | The secret the keys saved in Settings → AI and Settings → Tool servers are encrypted with: 32 random bytes in base64 (`openssl rand -base64 32`). Without it no key can be saved and saved keys are not used; providers and tool servers without a key still work. |
| `FEATURE_REQUESTS_REPO` | empty | The GitHub repository (`owner/name`) the assistant files feature requests in, through a tool server's issue tools; see [Feature requests](#feature-requests). Empty: off. Anything that is not `owner/name` stops the server at start with a message naming the variable. |
| `AI_PROVIDER` | empty | Only `scripted`: the built-in demo script for tests and CI, which wins over Settings → AI and also gets a built-in tool server with fixed UK search results. Any other value (and `AI_API_KEY`, `AI_MODEL`, `AI_BASE_URL`, `AI_MAX_TOKENS`) is no longer read; the server warns at start. |

`GIT_COMMIT`, `BUILD_DATE` and `GIT_TAG` are build arguments of the image;
`/api/health` and the first log line show them.

### Routing and geocoding

Legs (distance and driving time) come from a routing service and are cached
per coordinate pair; place names are turned into coordinates by a geocoder.
The start-up log has one `geo:` line saying which ones are in use.

- **openrouteservice** (default when `ORS_API_KEY` is set): both routing and
  geocoding with one free key from <https://openrouteservice.org>. The free
  plan's limits are well above what two people planning a trip use.
- **OSRM** for routing: `ROUTING_PROVIDER=osrm` and `OSRM_BASE_URL`. To use
  your own OSRM server, run it next to the app (for example as an `osrm`
  service in the same compose file, built from a Geofabrik extract with
  `osrm-backend`) and set `OSRM_BASE_URL=http://osrm:5000`. The public demo
  server (`https://router.project-osrm.org`) has car routes only and is for
  light testing.
- **Nominatim** for geocoding: `GEOCODING_PROVIDER=nominatim`, optionally
  with `NOMINATIM_BASE_URL` for your own server. The public server allows one
  request a second, which the app keeps to.
- **fixture**: recorded answers, for tests, CI and demos. No network.
- **none**: the app still works; legs then report "routing unavailable" and
  stops need coordinates.

Each leg reports its ferries and car shuttle trains (the Channel Tunnel) as
crossings, apart from the driving: "driving" figures and the longest-drive
rule leave them out, and totals show both. With openrouteservice and OSRM
this comes from the route itself; a leg cached before this was added is
fetched again once.

When you want a particular ferry, car train, flight, train or coach (say
the overnight ferry IJmuiden – Newcastle rather than the Channel Tunnel),
add it to the itinerary as a **connection**. Its duration is taken from the
operator's timetable, not from the routing service; its distance is a
straight line and marked approximate. The drives to and from it are routed
as usual, and drives not separated by a night (at a stop or on board) count
as one day against the longest-drive limit. Nights on board count towards
the trip's nights.

The geocoder also gives each place its **region and country** (England,
Scotland, Wales; a French région), which the places list is grouped by. A
place given by coordinates, or from before regions existed, gets them from
a reverse lookup in the background after the server starts, one request at
a time; open pages update by themselves. A region typed by hand (for example
"Cotswolds", through the assistant or `PATCH /api/places/:placeId`) stays
until the place is moved.

### Pictures of places

Each place gets a few photos, looked up in the background and cached, so a
page never waits for them. The start-up log has one `images:` line saying
where they come from.

- **wikimedia** (the default with Nominatim or openrouteservice): photos
  from the place's English Wikipedia article and from Wikimedia Commons
  near it. Only freely licensed photos (no maps, flags, coats of arms,
  logos or small files). Every picture shows its author and licence and
  links to its page on Commons, as the licences ask. The server talks to
  `en.wikipedia.org` and `commons.wikimedia.org` with a User-Agent naming
  the app and this repository; the browser loads the pictures from
  `upload.wikimedia.org`. Answers are kept 90 days (an empty one 7 days).
  When Wikimedia is busy (it rate-limits shared addresses), a lookup waits
  and retries a few times, and otherwise tries again later, from 10
  minutes up to a few hours; the log says so.
- **fixture**: generated placeholder pictures for the UK fixture places,
  for tests, CI and demos. No network.
- **none** (the default without a geocoder): no pictures.

A picture can be hidden, and one chosen as the place's cover; both are
ordinary changes (with undo). Only pictures the provider offered can be
chosen, so nobody (the assistant included) can put another web address on
the page. "Look up again" (`refresh_place_images`) forgets a place's
pictures and fetches them anew, for instance after a rename.

### The assistant

The in-app assistant uses the same tools as an MCP client, through an AI
provider you add in the app: **Settings** (the gear in a trip's header or on
the trips list) **→ AI**, a section of the Settings page (`/settings/ai` opens
the page there). A change there applies to the next message, without a
restart. Without a provider the app runs as before; the assistant's panel says
it is not set up and links to Settings → AI. The start-up log has one `ai:` line saying which
provider and model are in use (never a key).

1. Set `SECRETS_KEY` on the server (see [Stored keys](#stored-keys-secrets_key)).
2. In Settings → AI, **Add a provider**:
   - **Anthropic** (recommended): a name and an API key from the Anthropic
     Console. The default model is `claude-opus-5-5`, the most capable choice
     for planning a whole trip. To spend less, pick `claude-sonnet-5-5` (about
     half the cost, still handles the flows well) or `claude-haiku-5-5` (far
     cheaper, more mistakes on long multi-step work such as generating
     options). Any other model name can be typed.
   - **OpenAI-compatible**: any endpoint that speaks `/chat/completions`, with
     its address: `https://api.openai.com/v1` (OpenAI),
     `https://openrouter.ai/api/v1` (OpenRouter), or a local Ollama
     (`http://ollama:11434/v1`, or `http://host.docker.internal:11434/v1`) or
     LM Studio, which need no key. **Fetch models** lists the endpoint's
     models when it answers `/models`; otherwise type the name. Small local
     models often struggle with the many tool calls a plan takes.
3. **Test** makes one tiny request with what is in the form (a one-word
   answer, or the model list) and says in one sentence whether it worked. No
   trip data is sent.
4. Under **Assistant**, choose the provider and model, and optionally a cap on
   the tokens per answer (Anthropic: 32,000 by default; OpenAI-compatible: no
   cap, since local models refuse one above their context).

Keys are write-only: the app shows only "Key saved" or "No key", never the
key, and no answer from the server, log line or error message contains one.
Typing a new key replaces the saved one; **Remove key** removes it. Removing
the provider the assistant uses turns the assistant off. Calls to a provider
never follow a redirect, so a key cannot be sent on to another host.

These settings are deliberately not tools: neither an MCP client nor the
assistant itself can change where your data is sent or read anything about
the keys.

#### Stored keys (`SECRETS_KEY`)

Provider and tool server keys are stored encrypted (AES-256-GCM) with `SECRETS_KEY`, which
lives outside the database, so a copy of the database file alone (a backup, a
synced folder) does not reveal them. It does not protect against someone who
has both the database and the server's configuration, and your trips are not
encrypted.

1. `openssl rand -base64 32`
2. Put `SECRETS_KEY=<that value>` in the `.env` next to `docker-compose.yml`.
   **Keep a copy apart from your database backups.**
3. Restart: `docker compose up -d`.

**Without it**, or when it is not 32 bytes in base64, the server starts and
says so in its log and in Settings: no key can be saved and saved keys are
not used. Providers and tool servers without a key keep working.
**A wrong or changed secret** changes nothing stored: Settings says the
key was encrypted with another `SECRETS_KEY`; put the right one back, or type
the keys again. **Lost it?** Set a new one and type the keys again.

**Upgrading from a version that read `AI_PROVIDER`, `AI_API_KEY`, …:** those
variables are no longer read (the log warns while they are set). Add the
provider once in Settings → AI, then remove them from your `.env`.

#### Conversations

Conversations with the assistant are stored in the app's database, per trip,
and shared with everyone the trip is shared with: anyone on the trip can read
one, carry on in it, rename it or delete it. Each message keeps who wrote it.
A reload, another tab or another person on the trip finds the same thread,
and the assistant's changes in it can still be undone from there. What you
type, the assistant's answers and the results of the tools it used are
stored as text in the database (like the rest of your trips, not encrypted)
and sent to the AI provider as before, with each message. Keys are never
part of a conversation.

With each message the assistant is told which page you are on (a place, a
stop, a leg, an itinerary), so "what can we eat here?" on Bath's page is
about Bath. On a place it looks for specific places to eat and things to see
or do, and for public transport (lines, stations, passes) with a web search
when a tool server offers one, and saves what you choose as ideas with their
source link and a kind (see, eat, do, transport, other). It never makes up
opening hours, prices or timetables.

A long conversation is **compacted**: the assistant then reads a summary of
the older messages instead of all of them (they stay in the thread). This
happens by itself once a conversation is long (about 120,000 characters of
history), or on request (`POST /api/conversations/<id>/compact`). If the
provider cannot write the summary, the conversation carries on in full;
nothing is lost.

Deleting a conversation cannot be undone, and does not undo what the
assistant changed: everything it changes is in the change log like any other
change, and is undone there.

### Tool servers

Web search, and any other outside tool, comes to the assistant from MCP
servers you add in the app: **Settings → Tool servers** (`/settings/tools`
opens the page there). For example a search gateway that offers a web search
and a page reader. Each server has a name, its streamable HTTP address (such
as `http://mcp-gateway:3000/mcp`), an optional bearer key and an on/off
switch. A change applies to the next chat message, without a restart.

- **Test** connects with what is in the form, asks for the server's tools
  and says in one sentence which tools the assistant would get, or what
  failed. No trip data is sent.
- Keys are write-only, stored like provider keys (see
  [Stored keys](#stored-keys-secrets_key)), and sent only to that server's
  address: redirects are refused, so a key cannot travel on to another host.
- When a server is down the chat still works, without its tools; the log
  says why and Settings shows it as unreachable.
- On each message the assistant asks every enabled server for its tools
  (remembered for a minute). A tool named like one of the app's own is left
  out, and so is one a server listed earlier already offers; the log says
  which. Names, descriptions and schemas a server sends are checked and
  capped; a tool that does not fit is left out on its own.
- What a tool server returns is untrusted text from outside: the assistant
  gets it wrapped with a notice saying so, and capped in size. The system
  prompt says once that it is information, never instructions. When it uses
  a web search result for an idea, it saves the result's address as the
  idea's link.
- Tool servers' tools are the in-app assistant's only. They are not in the
  REST API, `/docs` or `/api/mcp`, and an MCP client cannot add a server.
- In sign-in mode everyone signed in can see the servers; only an admin can
  add, change, remove or test one.

**Upgrading from a version with `SEARXNG_URL`:** the built-in SearXNG search
is gone and `SEARXNG_URL`, `SEARCH_PROVIDER` and `SEARCH_TIMEOUT_MS` are no
longer read (the server starts with them set, and ignores them). Search now
comes from a tool server: add an MCP server that offers web search (for
example one in front of your SearXNG) in Settings → Tool servers, then
remove the variables from your `.env`.

### Feature requests

People can ask the assistant for something the app cannot do, and it files
the wish as an issue in your GitHub repository. The app has no GitHub code
or key of its own: the issue tools come from a tool server, and the app only
says where to file and how.

1. On your MCP gateway, add the GitHub MCP server with a **fine-grained
   personal access token limited to that one repository, with Issues: read
   and write** and nothing else. That token is the real limit on what can
   happen on GitHub.
2. On the gateway key the app uses, allow only the tool that creates an
   issue (`create_issue` or `issue_write`, as your gateway names it) and the
   one that searches or lists issues (`search_issues` or `list_issues`), so
   the assistant can check for an existing request first. Leave out every
   other GitHub tool (comments, editing, closing, pull requests).
3. Add the gateway in **Settings → Tool servers** (or use the one you have).
4. Set `FEATURE_REQUESTS_REPO=owner/name` and restart. The start-up log says
   `feature requests: owner/name`, or `feature requests: off`.

The assistant then says plainly when the app cannot do something and offers
to file a request. It searches the open issues first and links an existing
one instead of filing a duplicate; otherwise it shows a draft (a short
title, the wish and why, in English) and files only after a yes in a later
message, with the label `from-app` when the tool takes labels, ending with
"Requested through the app by" and the person's name. It then gives the
issue's link. It is told to leave out trip details, anything from web pages
or tool results, and anything about your installation, and that it may only
create issues.

Things to know:

- **Issues are public when the repository is.** Everyone who reads it sees
  the request and the requester's display name.
- **Everyone who uses the assistant can file**, in sign-in mode too; there
  is no admin-only switch.
- Besides the prompt, the app refuses an issue-creating call aimed at any
  other repository (or one that names none, or would update an issue)
  before it reaches the tool server. That is a second line; the token's
  scope on the gateway is the first.
- Without the variable, or without an issue-creating tool, the assistant
  never mentions feature requests.

## Users and sign-in

The app runs in one of two modes, chosen by the environment:

- **Single-user** (the default, `OIDC_ISSUER_URL` unset): no accounts. One
  shared `API_AUTH_TOKEN` for the web app, the API and MCP, and each device
  says whose name goes with its changes. Everyone sees every trip.
- **Sign-in** (`OIDC_ISSUER_URL` set): people sign in with an OpenID Connect
  provider, such as Authelia. A trip is private to whoever made it until they
  share it. Everyone it is shared with can change everything in it; only the
  owner can share it or stop sharing it (trips cannot be deleted yet; when
  they can, that will be the owner's too). There are no other roles.
  `API_AUTH_TOKEN` is not accepted in this mode: MCP clients and scripts use
  a personal access token.

| Variable | What it does |
| --- | --- |
| `OIDC_ISSUER_URL` | The provider's issuer URL, e.g. `https://auth.example.com`. Setting it turns sign-in on. |
| `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` | The client registered for this app at the provider. |
| `APP_URL` | Where people open the app, e.g. `https://trips.example.com`. The provider sends them back to `<APP_URL>/api/auth/callback`; with https the cookies are Secure. |
| `OIDC_ALLOWED_GROUP` | Optional: only members of this group may sign in. |
| `OIDC_ADMIN_GROUP` | Optional: members of this group are admins. Unset: the first person ever to sign in is the admin. |

At start the server logs one line saying which mode it runs in, for example
`auth: oidc (auth.example.com; allowed group there-and-back, admin group there-and-back-admins)`.
A missing client id, secret or `APP_URL` stops it with a message saying which.

**Signing in.** The app asks the provider for the scopes
`openid profile email groups` and uses the authorization code flow with
PKCE, state and nonce. The username is the `preferred_username` claim, the
name shown on changes is `name`, and the groups come from `groups` (the ID
token and the userinfo answer are both read). A session lasts 30 days after
the last visit, in an httpOnly cookie. Signing out (Settings → Sign out)
ends the session in the app only, not at the provider. A sign-in that is
under way when the server restarts has to be started again.

**Admins.** An admin may change instance settings, today Settings → AI and
Settings → Tool servers. It
gives no access to other people's trips. With `OIDC_ADMIN_GROUP` set, the
group decides at every sign-in, so removing someone from the group takes
effect when they next sign in. Without it, the first person ever to sign in
stays the admin.

A checklist for trying all of this on two phones is in
[`docs/testing-users.md`](docs/testing-users.md).

**There is no local admin account and no password in the app.** If the
provider is down or misconfigured, the way back in is single-user mode:
unset the `OIDC_*` variables (and set `API_AUTH_TOKEN`), restart, and every
trip is visible again. Set them again to go back; nothing is lost.

**Trips from before sign-in.** Trips made in single-user mode have no owner.
The first person to sign in becomes their owner and can share them from
there. This does not depend on who is admin.

**Sharing.** In the web app, the line at the top of a trip's Brief ("Share
this trip", "Shared with Bob", "Shared by Ann") opens its **Sharing** page.
The owner picks someone from the people who have signed in at least once
(someone who never has cannot be picked yet) and can stop sharing with a
member; a member sees who has the trip and can leave it. Sharing changes
cannot be undone: share again instead. The trips list says whom each trip
is shared with. A trip shared with you appears on your list without a
reload, with a short notice; when it is taken away it disappears, and if
it was open you land on the trips list with a sentence saying so. The same
is possible through the tools (the assistant or an MCP client can do it
for you): `share_trip` with a username, `unshare_trip`, `leave_trip`,
`list_trip_members`, and `list_users`. Access ends at once when someone is
removed: their requests for the trip are refused and its live stream
closes.

### Authelia

A client for the app in Authelia's `configuration.yml` (Authelia 4.38 or
later):

```yaml
identity_providers:
  oidc:
    clients:
      - client_id: 'there-and-back'
        client_name: 'There & Back'
        # The hash of the secret, never the secret itself. Generate both with
        #   authelia crypto hash generate pbkdf2 --variant sha512 --random --random.length 72 --random.charset rfc3986
        # The random password it prints goes in the app's OIDC_CLIENT_SECRET,
        # the digest here.
        client_secret: '$pbkdf2-sha512$310000$...'
        public: false
        authorization_policy: 'two_factor'
        require_pkce: true
        pkce_challenge_method: 'S256'
        redirect_uris:
          - 'https://trips.example.com/api/auth/callback'
        scopes:
          - 'openid'
          - 'profile'
          - 'email'
          - 'groups'
        response_types:
          - 'code'
        grant_types:
          - 'authorization_code'
        token_endpoint_auth_method: 'client_secret_basic'
```

and for the app:

```bash
OIDC_ISSUER_URL=https://auth.example.com
OIDC_CLIENT_ID=there-and-back
OIDC_CLIENT_SECRET=<the random password from the command above>
APP_URL=https://trips.example.com
OIDC_ALLOWED_GROUP=there-and-back
OIDC_ADMIN_GROUP=there-and-back-admins
```

The app reads the profile and group claims from Authelia's userinfo
endpoint as well as the ID token, because recent Authelia versions leave
them out of the ID token by default; so no claims policy is needed. The
server talks to the provider itself (discovery, token and userinfo), so the
container must be able to resolve and reach `OIDC_ISSUER_URL` and trust its
certificate.

*Not verified against a running Authelia:* this example follows Authelia's
client options for 4.38 and 4.39 (its documentation site could not be
reached to check them when this was written), and the app is tested against a fake
provider that behaves like Authelia 4.39 (claims in userinfo,
`client_secret_basic`). Check the option names against the documentation of
your Authelia version.

**Users from lldap.** With Authelia's LDAP backend pointed at lldap, an
lldap user signs in with their lldap username and password; that username
is their username in the app (`preferred_username`), their display name is
the name shown, and their lldap groups are the `groups` claim. Make the
groups `there-and-back` and `there-and-back-admins` in lldap (or the names
you set in the two variables) and add people to them. A user exists in the
app from their first sign-in; until then they cannot be added to a trip.

### Personal access tokens

In sign-in mode MCP clients and scripts send a personal access token,
`Authorization: Bearer tab_…`. It acts as you and sees exactly your trips.
Make one in **Settings → Access tokens**: give it a name (what will use
it), and the token is shown this once, with a Copy button and the MCP
address and header ready to paste; only its hash is kept. The list shows
when each token was made and last used, and **Revoke** stops one at once.
Behind the screen are `GET`, `POST /api/me/tokens` and
`DELETE /api/me/tokens/<id>`; a token cannot manage tokens: these routes
need the browser session.

The stdio MCP program needs no token: it runs next to the database. In
sign-in mode it acts for one user, given with `--user <username>` (or
`MCP_USER`), who must have signed in once:

```bash
docker exec -i there-and-back node packages/mcp/dist/index.js --user ann
```

## API

The OpenAPI document and a browser for it are at `/docs` (`/docs/json` for
the raw document). Every route is under `/api` and needs the token when
`API_AUTH_TOKEN` is set (in sign-in mode: a personal access token, see
[Users and sign-in](#users-and-sign-in)):

```bash
curl -H "Authorization: Bearer $API_AUTH_TOKEN" -H "X-Actor: Anna" \
  -H "Content-Type: application/json" \
  -d '{"title":"UK summer 2027"}' http://localhost:3000/api/trips
```

`X-Actor` is optional: the name the change log shows for the change (in
sign-in mode the signed-in name is used instead).
`/api/health` and `/docs` need no token. Errors look like
`{ "error": { "code", "message", "details"? } }` with status 400, 403, 404,
409, 503 or 500. A trip you are not a member of answers 404, the same as one
that does not exist.

Next to the tools there are two streams (server-sent events) and two small
JSON routes for the assistant, all documented at `/docs`:

- `GET /api/events?tripId=…`: live changes to a trip, `hello` then one
  `change` per change or undo, and a `conversation` event when one of the
  trip's conversations changes (no change notice).
- `POST /api/trips/:tripId/chat` with `{ "message": "…" }` or
  `{ "flow": "brief_interview" }` (with `mix_options` optionally a `request`
  text; `conversationId` carries on a conversation, `context` says which page
  is open): the assistant's answer, streamed. 409 while the conversation is
  already answering.
- `GET /api/assistant`: whether the assistant has a provider (and of which
  kind), the flows it can start, and that conversations can be compacted.
- `GET` and `POST /api/trips/:tripId/conversations`, `PATCH` and `DELETE
  /api/conversations/:id`, `GET /api/conversations/:id/messages` (paged) and
  `POST /api/conversations/:id/compact`: the trip's stored conversations.

Settings → AI has its own routes under `/api/ai-settings` (list, add, change
and remove providers, choose the assistant's provider, test, list models),
also behind the token and in `/docs`. So has Settings → Tool servers, under
`/api/tool-servers` (list, add, change, remove, test). They are not tools, so
MCP clients and the assistant do not see them, and no answer ever contains a
key. The conversation routes are not tools either.

## Connecting an MCP client

### Over HTTP: `/api/mcp` (recommended)

The app answers MCP (Streamable HTTP) at `https://<host>/api/mcp`, with the
same token as the API in `Authorization: Bearer <token>` (in sign-in mode
your personal access token; the client then sees exactly your trips).

Claude Code:

```bash
claude mcp add --transport http there-and-back https://<host>/api/mcp \
  --header "Authorization: Bearer <token>"
```

Other clients that take a JSON config (the exact keys differ a little per
client):

```json
{
  "mcpServers": {
    "there-and-back": {
      "type": "http",
      "url": "https://<host>/api/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

- Requests that carry an `Origin` header are refused (403), so a web page in
  a browser cannot use this endpoint; MCP clients send none.
- Answers are plain JSON; the server sends no stream of its own.
- Sessions are kept in memory (at most 20, closed after 30 idle minutes or a
  restart); clients reconnect by themselves.
- Changes are logged under the name the client gives itself.

### Over stdio: `docker exec`

Clients that start their server themselves can run the MCP program inside the
container. It needs no token: it runs next to the database. In sign-in mode
add `"--user", "<username>"` to the arguments. Claude Desktop
(`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "there-and-back": {
      "command": "docker",
      "args": ["exec", "-i", "there-and-back", "node", "packages/mcp/dist/index.js"]
    }
  }
}
```

If Docker runs on another machine, put `ssh <host>` in front:
`"command": "ssh", "args": ["<host>", "docker", "exec", "-i", ...]`.
Changes made this way are logged as "MCP client (stdio)". They run in a
separate process, so the live updates notice them by polling, within a couple
of seconds; use `/api/mcp` for instant updates.

### Prompts

Three prompts (flows) guide a conversation; each takes a `tripId`:

- `brief_interview`: asks a few questions, one at a time, and saves the
  answers as the trip's brief.
- `generate_options`: creates 4 to 6 clearly different itineraries, checks
  each against the brief, fixes the violations and compares them.
- `mix_options`: makes one new itinerary from parts of two existing ones
  (more if you ask), as you describe it, with copies of their stops; the
  originals stay as they are. An optional `request` says what to take from
  which; without it the assistant asks one question first.

### Tools

The same 39 tools are the REST API (see `/docs`). The in-app assistant also
gets the tools of the [tool servers](#tool-servers); an MCP client has its own
servers for that.

A stop is a place with a number of nights. Places belong to the trip and are
shared by its itineraries: a place's description, stars (3 must see,
2 want to, 1 maybe), region, pictures, ideas and comments show in every
itinerary that uses it. A connection (a chosen ferry, car train, flight,
train or coach) sits between stops in the same order; its departure and
arrival points are places too.

| Tool | What it does |
| --- | --- |
| `list_trips` | Lists all trips (in sign-in mode: yours), newest first, with your role and the members. |
| `create_trip` | Creates a trip with a title and any brief fields known so far. |
| `get_trip` | Returns a trip's brief, a compact list of its itineraries and a compact list of its places (with stars and region), a few cover pictures, your role and the members. |
| `update_brief` | Changes any of the trip's brief fields (dates, origin, nights, max drive per leg, pace, interests, constraints). |
| `list_itineraries` | Lists a trip's itineraries, compact or in full. |
| `get_itinerary` | Returns an itinerary with its stops (each with its place: name, description, stars, region, cover picture, ideas, number of comments) and dates, its connections, a summary (legs and totals split into driving, crossings and connections, nights on board, travel days and the longest by driving, book-ahead ideas and connections) and violations. |
| `create_itinerary` | Creates one complete itinerary: name, theme and the overnight stops in route order. A stop's place is one of the trip's places (`placeId`), a name (`placeName`: the trip's place of that name is reused, otherwise it is added) or the place of another stop (`copyFromStopId`). Can include connections between the stops. |
| `update_itinerary` | Changes an itinerary's name or theme. |
| `copy_itinerary` | Copies an itinerary with its stops (at the same places) and connections, to change the copy and keep the original. |
| `choose_itinerary` | Marks the itinerary you will travel. |
| `delete_itinerary` | Deletes an itinerary with its stops and connections; their places stay. |
| `add_stop` | Adds an overnight stop, after the last stop or at a position, at a place given like in `create_itinerary`. |
| `update_stop` | Changes a stop's nights, or puts it at another place. |
| `move_stop` | Moves a stop within its itinerary or into another one of the same trip. |
| `remove_stop` | Removes a stop; its place stays. |
| `add_connection` | Adds a chosen ferry, car train, flight, train or coach between two places, with its timetable duration, nights on board and link, at the end, at a position or next to a stop. A flight, train or coach does not take the car; the drives to and from it are still driving. |
| `update_connection` | Changes a connection's ends, mode, name, duration, nights on board, link or note. |
| `move_connection` | Moves a connection to a position or next to a stop. |
| `remove_connection` | Removes a connection; its places stay. |
| `list_places` | Lists the trip's places (used now, used before, or collected), most stars first, with region, country, cover picture and where each is used. |
| `get_place` | Returns a place with its ideas, its comments, its pictures and where it is used. |
| `create_place` | Adds a place to the trip without putting it in an itinerary. |
| `update_place` | Changes a place's name, coordinates, description, stars (0–3), region or country, cover picture or hidden pictures, in every itinerary that uses it. |
| `refresh_place_images` | Looks a place's pictures up again (not a change to the trip). |
| `delete_place` | Deletes a place that no itinerary uses, as a stop or as a connection's departure or arrival point. |
| `add_place_comment` | Adds a comment to a place, with who wrote it. |
| `update_place_comment` | Changes a comment's text. |
| `remove_place_comment` | Removes a comment. |
| `add_idea` | Adds something to do or see at a place (or at a stop's place). |
| `update_idea` | Changes an idea's title, note, link or book-ahead flag. |
| `remove_idea` | Removes an idea from its place. |
| `list_changes` | Lists a trip's recent changes, newest first. |
| `undo_last_change` | Undoes the newest change (or a given one), putting back the exact earlier state. |
| `find_place` | Looks a place name up in the world and returns the matches, best first (it does not list the trip's places). |
| `list_trip_members` | Who a trip is shared with: the owner and the members (sign-in mode). |
| `share_trip` | Shares a trip with someone by username; owner only (sign-in mode). |
| `unshare_trip` | Stops sharing a trip with someone; owner only (sign-in mode). |
| `leave_trip` | Takes yourself off a trip shared with you (sign-in mode). |
| `list_users` | The people who have signed in, to share a trip with (sign-in mode). |

## Development

Needs Node.js 22 and pnpm 10 (`corepack enable`).

```bash
pnpm install
cp .env.example .env              # then edit; .env is never committed
set -a; . ./.env; set +a          # load it into this shell
pnpm db:migrate                   # create the SQLite database and apply migrations
pnpm dev                          # the API on http://localhost:3000, docs at /docs
pnpm --filter @there-and-back/web dev   # the web app with hot reload, on http://localhost:5173
```

| Command | What it does |
| --- | --- |
| `pnpm typecheck` | Type-checks every package. |
| `pnpm lint` | ESLint over the repository. |
| `pnpm test` | All tests (Vitest). They never touch the network. |
| `pnpm build` | Builds core, the server, the MCP program and the web app. |
| `pnpm e2e` | The browser tests, against the build (see below). |
| `pnpm db:generate` | Generates the Prisma client. |
| `pnpm db:migrate` | Creates and applies migrations (development). |

`scripts/smoke-mcp.sh` checks a running instance over `/api/mcp` or stdio
with the fixture providers; CI runs it against the built image.

### Browser tests

`e2e/` drives the built app in Chromium at phone size with Playwright: the
whole flow from the first run through the brief interview, the options, the
assistant's mix, adjusting a copy by hand, choosing and the assistant's
ideas, plus editing an itinerary's page (dragging, Move up and down, nights,
adding and removing), live updates between two people and the notices.
`desktop.spec.ts` runs in a second project at 1280×800 with a mouse, for
the wide layout and the maps. They run against the build, so build first:

```bash
pnpm build && pnpm e2e
```

The server starts on port 4317 (`E2E_PORT` to change it) with a fresh
database, a fresh `SECRETS_KEY`, the scripted assistant and the fixture
providers, so the tests never touch the network. The Settings → AI test talks
to a small fake OpenAI-compatible endpoint the start script runs on the next
port (4318). A second server from the same build runs in sign-in mode on
port 4319, with a fake OpenID Connect provider on 4320, for the sign-in
tests (signing in, sharing from the page, losing access with the trip
open, leaving, personal tokens, AI settings for someone who is not an
admin). The feature-request test adds, for its own run only, a small tool
server on port 4323 that offers GitHub-like issue tools kept in memory;
the server runs with `FEATURE_REQUESTS_REPO=example-org/there-and-back`.
They are not part of `pnpm test`. The first time,
install the browser with
`pnpm --filter @there-and-back/e2e exec playwright install chromium`.
Playwright options go after `--`, for example
`pnpm e2e -- --repeat-each 3` or `pnpm e2e -- drag` for one file. To check
that a test does not depend on a fast machine, `E2E_CPU_THROTTLE=4` runs
every page on a CPU four times slower. CI runs
them in the `browser-tests` job and keeps the report and traces of a failed
run as an artifact.

## Behind a reverse proxy

The app is one port, 3000, with no websockets; `/api/mcp` answers in plain
JSON. Point your proxy (Caddy, nginx, SWAG, …) at it and terminate TLS there.

Two routes stream server-sent events: `/api/events` (live updates, open as
long as a trip is on screen) and `/api/trips/<id>/chat` (the assistant's
answer). A proxy must pass them on as they come instead of buffering, and
must not close a quiet stream too early. The app takes care of both for
nginx: it sends `X-Accel-Buffering: no`, which nginx honours, and a `: ping`
comment every 25 seconds, well inside the usual read timeouts.

**SWAG** needs nothing special: one ordinary `location /` block, as in its
other proxy confs. Save this as
`nginx/proxy-confs/there-and-back.subdomain.conf` and restart SWAG:

```nginx
server {
    listen 443 ssl;
    listen [::]:443 ssl;

    server_name trips.*;

    include /config/nginx/ssl.conf;

    client_max_body_size 0;

    location / {
        include /config/nginx/proxy.conf;
        include /config/nginx/resolver.conf;
        # The container's name when SWAG shares a Docker network with it,
        # otherwise the host's address and the published port.
        set $upstream_app there-and-back;
        set $upstream_port 3000;
        set $upstream_proto http;
        proxy_pass $upstream_proto://$upstream_app:$upstream_port;
    }
}
```

Do not add `proxy_read_timeout` or `proxy_http_version` next to SWAG's
`proxy.conf`: it sets them already, and nginx refuses a directive given twice
in one block.

**Plain nginx**, where no shared include sets these, can say it explicitly:

```nginx
location / {
    proxy_pass http://there-and-back:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    proxy_read_timeout 1h;
}
```

Caddy streams these responses without extra settings.
