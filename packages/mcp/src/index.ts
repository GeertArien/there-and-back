#!/usr/bin/env node
// The MCP program over stdio, for clients that start it themselves, e.g.
//   docker exec -i <container> node packages/mcp/dist/index.js
//
// stdout carries the protocol, so everything this program says for people
// (the geo and search lines, errors) goes to stderr.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { FLOWS, TOOLS, TripEvents, createGeo, createSearch, createServices, prisma } from "@there-and-back/core";
import { buildMcpServer } from "./server.js";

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

// Its own emitter: this process has no SSE listeners. The server notices
// these changes by polling the change log (see "Events" in docs/decisions.md).
const events = new TripEvents();
const services = createServices({ prisma, legs: geo.legs, geocoder: geo.geocoder, events, search: search.provider });

await buildMcpServer({
  tools: TOOLS,
  services,
  prompts: FLOWS,
  actorLabel: "MCP client (stdio)",
  onError: (tool, err) => console.error(`MCP tool ${tool} failed:`, err),
}).connect(new StdioServerTransport());
