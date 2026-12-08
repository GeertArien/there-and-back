// A tool server on localhost for tests and the browser tests: the MCP SDK's
// Streamable HTTP server transport in a plain node:http server, answering
// only requests with the right bearer key. Stateless (a fresh MCP server per
// request, plain JSON answers), which is all the assistant needs.
//
// Imports packages only, no other source file, so the browser tests' start
// script can load it straight from source with Node.
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

export interface FakeToolServerOptions {
  /** 0 (the default) picks a free port. */
  port?: number;
  host?: string;
  /** When set, requests without `Authorization: Bearer <key>` get 401. */
  key?: string;
  /** A new MCP server for each request (e.g. fixtureToolServer). */
  server: () => McpServer;
  /** Answers every request with a 307 to this address, to test that redirects are refused. */
  redirectTo?: string;
  /** Waits this long before answering a tools/call, to test timeouts. */
  callDelayMs?: number;
}

/** One request the fake server received. */
export interface FakeToolServerRequest {
  method: string;
  /** The JSON-RPC method of a POST, e.g. "tools/list". */
  rpc: string | null;
  authorization: string | null;
}

export interface FakeToolServer {
  /** The endpoint address, e.g. http://127.0.0.1:41234/mcp. */
  url: string;
  requests: FakeToolServerRequest[];
  close(): Promise<void>;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => {
      body += chunk;
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

export async function startFakeToolServer(options: FakeToolServerOptions): Promise<FakeToolServer> {
  const requests: FakeToolServerRequest[] = [];
  const http: Server = createServer((req, res) => {
    void (async () => {
      const text = req.method === "POST" ? await readBody(req) : "";
      let body: unknown;
      try {
        body = text ? JSON.parse(text) : undefined;
      } catch {
        body = undefined;
      }
      const rpc = typeof (body as { method?: unknown } | undefined)?.method === "string" ? (body as { method: string }).method : null;
      requests.push({ method: req.method ?? "", rpc, authorization: req.headers.authorization ?? null });

      if (options.redirectTo) {
        res.writeHead(307, { Location: options.redirectTo }).end();
        return;
      }
      if (options.key && req.headers.authorization !== `Bearer ${options.key}`) {
        res.writeHead(401, { "Content-Type": "application/json" }).end('{"error":"unauthorized"}');
        return;
      }
      if (req.url?.split("?")[0] !== "/mcp") {
        res.writeHead(404).end();
        return;
      }
      if (req.method !== "POST") {
        // No long-lived stream and no sessions to end: stateless.
        res.writeHead(405, { Allow: "POST" }).end();
        return;
      }
      if (rpc === "tools/call" && options.callDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, options.callDelayMs));
        if (res.destroyed) return;
      }
      const server = options.server();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on("close", () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    })().catch(() => {
      if (!res.headersSent) res.writeHead(500).end();
    });
  });
  await new Promise<void>((resolve) => http.listen(options.port ?? 0, options.host ?? "127.0.0.1", resolve));
  const address = http.address() as AddressInfo;
  return {
    url: `http://${options.host ?? "127.0.0.1"}:${address.port}/mcp`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        http.closeAllConnections();
        http.close(() => resolve());
      }),
  };
}
