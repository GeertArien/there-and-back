# There & Back

A small self-hosted holiday planner for two people. A trip is a route of
overnight stops ("2 nights here, 3 nights there") that starts and ends at
home. There are no day schedules: a plan is the stops, the nights at each and
the drives between them.

Plans are mostly made and changed by an AI assistant through tools: connect
any MCP client (Claude Desktop, Claude Code, …) and ask it to interview you
for a brief and draw up a few options. Every change is logged and can be
undone. Distances and driving times always come from a routing service, never
from the model. It runs as one Docker container on a private network.

Stage 1 is the API and the MCP server. The web app and the in-app assistant
are coming in stage 2.

## Architecture

```
apps/server    Fastify: REST API and /api/mcp, both generated from the tool registry
packages/core  Prisma schema, repositories, services, geo, the tool registry, the flows
packages/mcp   Thin MCP adapter over core's registry; also a stdio program
```

All business logic lives in `packages/core`. Every capability is one entry in
its tool registry, and REST, MCP and (later) the assistant all serve that same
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
ORS_API_KEY=<your openrouteservice key>
```

Then:

```bash
docker compose up -d
curl http://localhost:3000/api/health
```

The database lives in the `there-and-back-data` volume; migrations run on
every start. Add any other variable from the table below to `environment:` in
the same way.

### Building it yourself

```bash
git clone https://github.com/GeertArien/there-and-back.git
cd there-and-back
cp .env.example .env          # then set API_AUTH_TOKEN and the geo settings
docker compose up -d --build
```

The repository's `docker-compose.yml` passes through every setting you are
likely to need.

To try it without any key, use the recorded fixture answers (UK places and
Antwerp only):

```bash
ROUTING_PROVIDER=fixture GEOCODING_PROVIDER=fixture docker compose up -d --build
```

## Configuration

Everything is configured with environment variables; `.env.example` has the
same list with comments.

| Variable | Default | What it does |
| --- | --- | --- |
| `DATABASE_URL` | image: `file:/data/there-and-back.db` | Prisma connection string. SQLite; a relative path is resolved from `packages/core/prisma`. |
| `PORT` / `HOST` | `3000` / `0.0.0.0` | Where the server listens. |
| `NODE_ENV` | image: `production` | `production` logs warnings and errors only; otherwise every request too. |
| `WEB_DIST_PATH` | `apps/web/dist` | Where the built web app is (stage 2). |
| `API_AUTH_TOKEN` | empty | The shared bearer token for the API and `/api/mcp`. Empty: everything is open, only for your own machine. |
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

Durations include ferry and shuttle time, as the routing services report it.

## API

The OpenAPI document and a browser for it are at `/docs` (`/docs/json` for
the raw document). Every route is under `/api` and needs the token when
`API_AUTH_TOKEN` is set:

```bash
curl -H "Authorization: Bearer $API_AUTH_TOKEN" -H "X-Actor: Anna" \
  -H "Content-Type: application/json" \
  -d '{"title":"UK summer 2027"}' http://localhost:3000/api/trips
```

`X-Actor` is optional: the name the change log shows for the change.
`/api/health` and `/docs` need no token. Errors look like
`{ "error": { "code", "message", "details"? } }` with status 400, 404, 409, 503
or 500.

## Connecting an MCP client

### Over HTTP: `/api/mcp` (recommended)

The app answers MCP (Streamable HTTP) at `https://<host>/api/mcp`, with the
same token as the API in `Authorization: Bearer <token>`.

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
container. It needs no token: it runs next to the database. Claude Desktop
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
separate process, so the web app (stage 2) notices them by polling, a couple
of seconds later; use `/api/mcp` for instant updates.

### Prompts

Two prompts (flows) guide a conversation; each takes a `tripId`:

- `brief_interview`: asks a few questions, one at a time, and saves the
  answers as the trip's brief.
- `generate_options`: creates 4 to 6 clearly different itineraries, checks
  each against the brief, fixes the violations and compares them.

### Tools

The same 21 tools are the REST API (see `/docs`).

| Tool | What it does |
| --- | --- |
| `list_trips` | Lists all trips, newest first. |
| `create_trip` | Creates a trip with a title and any brief fields known so far. |
| `get_trip` | Returns a trip's brief and a compact list of its itineraries. |
| `update_brief` | Changes any of the trip's brief fields (dates, origin, nights, max drive per leg, pace, interests, constraints). |
| `list_itineraries` | Lists a trip's itineraries, compact or in full. |
| `get_itinerary` | Returns an itinerary with its stops and dates, a summary (legs, totals, longest leg, book-ahead ideas) and violations. |
| `create_itinerary` | Creates one complete itinerary: name, theme and the overnight stops in route order. |
| `update_itinerary` | Changes an itinerary's name or theme. |
| `copy_itinerary` | Copies an itinerary with its stops and ideas, to change the copy and keep the original. |
| `choose_itinerary` | Marks the itinerary you will travel. |
| `delete_itinerary` | Deletes an itinerary with its stops and ideas. |
| `add_stop` | Adds an overnight stop, at the end or at a position. |
| `update_stop` | Changes a stop's place, nights or reason. |
| `move_stop` | Moves a stop within its itinerary or into another one of the same trip. |
| `remove_stop` | Removes a stop and its ideas. |
| `add_idea` | Adds something to do or see at a stop. |
| `update_idea` | Changes an idea's title, note, link or book-ahead flag. |
| `remove_idea` | Removes an idea from its stop. |
| `list_changes` | Lists a trip's recent changes, newest first. |
| `undo_last_change` | Undoes the newest change (or a given one), putting back the exact earlier state. |
| `find_place` | Looks a place name up and returns the matches, best first. |

## Development

Needs Node.js 22 and pnpm 10 (`corepack enable`).

```bash
pnpm install
cp .env.example .env              # then edit; .env is never committed
set -a; . ./.env; set +a          # load it into this shell
pnpm db:migrate                   # create the SQLite database and apply migrations
pnpm dev                          # the API on http://localhost:3000, docs at /docs
```

| Command | What it does |
| --- | --- |
| `pnpm typecheck` | Type-checks every package. |
| `pnpm lint` | ESLint over the repository. |
| `pnpm test` | All tests (Vitest). They never touch the network. |
| `pnpm build` | Builds core, the server and the MCP program. |
| `pnpm db:generate` | Generates the Prisma client. |
| `pnpm db:migrate` | Creates and applies migrations (development). |

`scripts/smoke-mcp.sh` checks a running instance over `/api/mcp` or stdio
with the fixture providers; CI runs it against the built image.

## Behind a reverse proxy

The app is one port, 3000, with plain HTTP requests only: no websockets, and
`/api/mcp` answers in plain JSON. Point your proxy (Caddy, nginx, SWAG, …) at
it and terminate TLS there; no special settings are needed. Server-sent events
for live updates come in stage 2.
