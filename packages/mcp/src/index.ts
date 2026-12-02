#!/usr/bin/env node
// The MCP program over stdio, for clients that start it themselves, e.g.
//   docker exec -i <container> node packages/mcp/dist/index.js
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { buildMcpServer } from "./server.js";

// TODO(lead): wire the real registry once core has it: `tools: TOOLS`,
// `services: <core's default services>`, `prompts: FLOWS`. Until then the
// program starts and answers, with no tools or prompts.
await buildMcpServer({ tools: [], services: {}, prompts: [] }).connect(new StdioServerTransport());
