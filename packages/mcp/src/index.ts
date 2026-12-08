#!/usr/bin/env node
// The MCP program over stdio, for clients that start it themselves, e.g.
//   docker exec -i <container> node packages/mcp/dist/index.js
// and with sign-in (OIDC_ISSUER_URL set), for whom it acts:
//   docker exec -i <container> node packages/mcp/dist/index.js --user ann
//
// stdout carries the protocol, so everything this program says for people
// (the geo line, errors) goes to stderr. Tool servers (decision 53) are the
// in-app assistant's only, so this program neither reads nor offers them.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  AccountService,
  FLOWS,
  TOOLS,
  TripEvents,
  createGeo,
  createImages,
  createPrismaStore,
  createServices,
  prisma,
} from "@there-and-back/core";
import { buildMcpServer } from "./server.js";
import { userArgument } from "./user-arg.js";

let geo: ReturnType<typeof createGeo>;
try {
  geo = createGeo(process.env, { prisma });
} catch (err) {
  // A misconfigured provider: the message names the variable to fix.
  console.error((err as Error).message);
  process.exit(1);
}
console.error(geo.describe());
// The same picture provider as the server, so this program reads the same
// cache. It never looks anything up itself (its background queue is not
// started); the server fills in what is missing when it next reads or starts.
let images: ReturnType<typeof createImages>;
try {
  images = createImages(process.env, { geocoderId: geo.geocoder?.id ?? null });
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
console.error(images.describe());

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
const services = createServices({ store, legs: geo.legs, geocoder: geo.geocoder, images: images.provider, events });

await buildMcpServer({
  tools: TOOLS,
  services,
  prompts: FLOWS,
  actorLabel: "MCP client (stdio)",
  ...(userId ? { userId } : {}),
  onError: (tool, err) => console.error(`MCP tool ${tool} failed:`, err),
}).connect(new StdioServerTransport());
