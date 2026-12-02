#!/usr/bin/env node
// The MCP program over stdio, for clients that start it themselves, e.g.
//   docker exec -i <container> node packages/mcp/dist/index.js
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { buildMcpServer } from "./server.js";

await buildMcpServer().connect(new StdioServerTransport());
