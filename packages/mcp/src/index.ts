#!/usr/bin/env node
// The MCP program over stdio, for clients that start it themselves, e.g.
//   docker exec -i <container> node packages/mcp/dist/index.js
// and with sign-in (OIDC_ISSUER_URL set), for whom it acts:
//   docker exec -i <container> node packages/mcp/dist/index.js --user ann
//
// stdout carries the protocol, so everything this program says for people
// (the geo and search lines, errors) goes to stderr.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  AccountService,
  FLOWS,
  TOOLS,
  TripEvents,
  createGeo,
  createPrismaStore,
  createSearch,
  createServices,
  prisma,
} from "@there-and-back/core";
import { buildMcpServer } from "./server.js";
import { userArgument } from "./user-arg.js";

let geo: ReturnType<typeof createGeo>;
let search: ReturnType<typeof createSearch>;
try {
  geo = createGeo(process.env, { prisma });
  search = createSearch(process.env);
} catch (err) {
  // A misconfigured provider: the message names the variable to fix.
  console.error((err as Error).message);
  process.exit(1);
}
console.error(geo.describe());
console.error(search.describe());

const store = createPrismaStore(prisma);

// Sign-in mode (decision 51): this program acts for one user, who must have
// signed in to the app once, and sees only their trips. Single-user mode:
// every trip, as before.
let userId: string | undefined;
const signIn = Boolean(process.env.OIDC_ISSUER_URL?.trim());
const username = userArgument(process.argv.slice(2), process.env);
if (signIn) {
  if (!username) {
    console.error(
      "This server signs people in (OIDC_ISSUER_URL is set), so the MCP program must know whom it acts for.\n" +
        "Start it with --user <username> (or set MCP_USER), e.g.\n" +
        "  docker exec -i there-and-back node packages/mcp/dist/index.js --user ann\n" +
        "Or connect your client to /api/mcp with a personal access token from Settings instead.",
    );
    process.exit(1);
  }
  const user = await new AccountService(store).findUserByUsername(username);
  if (!user) {
    console.error(`Nobody with the username "${username}" has signed in to the app yet. Sign in once in the browser, then start this again.`);
    process.exit(1);
  }
  userId = user.id;
  console.error(`acting for: ${user.username}`);
} else if (username) {
  console.error("--user is ignored: this server runs in single-user mode (no OIDC_ISSUER_URL).");
}

// Its own emitter: this process has no SSE listeners. The server notices
// these changes by polling the change log (see "Events" in docs/decisions.md).
const events = new TripEvents();
const services = createServices({ store, legs: geo.legs, geocoder: geo.geocoder, events, search: search.provider });

await buildMcpServer({
  tools: TOOLS,
  services,
  prompts: FLOWS,
  actorLabel: "MCP client (stdio)",
  ...(userId ? { userId } : {}),
  onError: (tool, err) => console.error(`MCP tool ${tool} failed:`, err),
}).connect(new StdioServerTransport());
