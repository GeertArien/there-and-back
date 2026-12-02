import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

/**
 * The MCP server, without a transport, so the stdio program, the server's
 * /api/mcp route and tests can all connect it their own way. No tools yet:
 * the adapters task registers one per entry of core's tool registry.
 */
export function buildMcpServer(): McpServer {
  return new McpServer({ name: "there-and-back", version: "0.0.0" });
}
