import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import type { Services, ToolDef } from "@there-and-back/core";
import { buildMcpServer, type PromptDef } from "@there-and-back/mcp";

export interface McpRouteOptions {
  tools: ToolDef[];
  services: Services;
  prompts?: PromptDef[];
  /** Limits, smaller in tests. */
  maxSessions?: number;
  idleMs?: number;
}

interface Session {
  /** The user whose personal token opened it (sign-in mode); only they can use it. */
  userId: string | null;
  transport: StreamableHTTPServerTransport;
  server: McpServer;
  lastUsed: number;
}

const MAX_BODY = 1024 * 1024;
const SESSION_HEADER = "mcp-session-id";
const LABEL_MAX = 40;

/** A JSON-RPC error answer, as the transport writes its own. */
function rpcError(reply: FastifyReply, status: number, code: number, message: string) {
  return reply.code(status).send({ jsonrpc: "2.0", error: { code, message }, id: null });
}

/**
 * The change-log label for a session (decision 8): the name the client gives
 * itself in `initialize`. It is only a label, so it is cleaned up rather than
 * refused: control characters out, trimmed, at most 40 characters.
 */
export function clientLabel(body: unknown): string | undefined {
  const name = (body as { params?: { clientInfo?: { name?: unknown } } }).params?.clientInfo?.name;
  if (typeof name !== "string") return undefined;
  // eslint-disable-next-line no-control-regex
  const label = name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, LABEL_MAX).trim();
  return label || undefined;
}

/**
 * The MCP server at the app's own address, `/api/mcp`, over the SDK's
 * Streamable HTTP transport, built from `packages/mcp` with the same tools
 * and services as the REST API. No business logic here.
 *
 * - **Plain JSON answers** (`enableJsonResponse`) and no long-lived GET
 *   stream (405): every tool answers at once and the server sends nothing of
 *   its own, so a reverse proxy needs no streaming settings.
 * - **The same token rule as the REST API** (`requireAuth`), except that in
 *   sign-in mode only a personal access token works here, never the
 *   browser's session cookie; a session acts for the token's user and only
 *   that user can use it.
 * - **No `Origin`:** a request that carries one is refused (403). Clients
 *   connect from a server or a local program; a browser page never needs
 *   this, and refusing it shuts out DNS rebinding.
 * - **Sessions** live in memory: at most 20, ended after 30 idle minutes, on
 *   DELETE, or when the server restarts. An unknown session id gets 404,
 *   which tells a client to connect again. Each session has its own MCP
 *   server, so its changes carry the client's own name.
 * - Nothing from request or response bodies is logged.
 */
export async function mcpRoutes(fastify: FastifyInstance, options: McpRouteOptions): Promise<void> {
  const sessions = new Map<string, Session>();
  const maxSessions = options.maxSessions ?? 20;
  const idleMs = options.idleMs ?? 30 * 60 * 1000;

  async function end(id: string) {
    const session = sessions.get(id);
    if (!session) return;
    sessions.delete(id);
    await session.transport.close().catch(() => undefined);
    await session.server.close().catch(() => undefined);
  }

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [id, s] of sessions) if (now - s.lastUsed > idleMs) void end(id);
  }, Math.min(60_000, idleMs));
  sweep.unref?.();
  fastify.addHook("onClose", async () => {
    clearInterval(sweep);
    await Promise.all([...sessions.keys()].map(end));
  });

  /** Refuse a browser request: one that carries an Origin header. */
  async function noOrigin(req: FastifyRequest, reply: FastifyReply) {
    if (req.headers.origin !== undefined) {
      return reply.code(403).send({ error: "Requests from a browser page are not accepted here." });
    }
  }

  /** Sign-in mode: MCP clients use a personal token, not a browser session. */
  async function bearerOnly(req: FastifyRequest, reply: FastifyReply) {
    if (req.authVia === "session") {
      return reply.code(401).send({ error: "Use a personal access token (Settings) for MCP clients." });
    }
  }

  const preHandler = [noOrigin, fastify.requireAuth, bearerOnly];
  const hide = { hide: true } as const; // not part of the REST API's OpenAPI document

  async function handle(req: FastifyRequest, reply: FastifyReply, session: Session) {
    session.lastUsed = Date.now();
    reply.hijack();
    await session.transport.handleRequest(req.raw, reply.raw, req.body);
  }

  async function newSession(actorLabel: string | undefined, userId: string | null): Promise<Session> {
    // Room for one more: close the session idle the longest.
    if (sessions.size >= maxSessions) {
      const oldest = [...sessions.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
      if (oldest) await end(oldest[0]);
    }
    const server = buildMcpServer({
      tools: options.tools,
      services: options.services,
      prompts: options.prompts ?? [],
      ...(actorLabel ? { actorLabel } : {}),
      ...(userId ? { userId } : {}),
      onError: (tool, err) => fastify.log.error({ tool, err }, "MCP tool failed"),
    });
    const session: Session = {
      userId,
      server,
      lastUsed: Date.now(),
      transport: new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        enableJsonResponse: true,
        onsessioninitialized: (id) => void sessions.set(id, session),
      }),
    };
    session.transport.onclose = () => {
      const id = session.transport.sessionId;
      if (id && sessions.get(id) === session) sessions.delete(id);
    };
    await server.connect(session.transport);
    return session;
  }

  fastify.post("/mcp", { preHandler, bodyLimit: MAX_BODY, schema: hide }, async (req, reply) => {
    const id = req.headers[SESSION_HEADER];
    if (typeof id === "string") {
      const session = sessions.get(id);
      if (!session || session.userId !== (req.user?.id ?? null)) {
        return rpcError(reply, 404, -32001, "Session not found: connect again.");
      }
      return handle(req, reply, session);
    }
    // No session yet: only `initialize` starts one. Anything else (a newer
    // client's discovery probe, say) is a 400, from which clients fall back
    // to `initialize`.
    if (!isInitializeRequest(req.body)) {
      return rpcError(reply, 400, -32000, "No session: start with initialize.");
    }
    const session = await newSession(clientLabel(req.body), req.user?.id ?? null);
    await handle(req, reply, session);
    // The transport refused the initialize (a wrong Accept header, say): no
    // session came of it, so close what was built for it.
    if (!session.transport.sessionId) {
      await session.transport.close().catch(() => undefined);
      await session.server.close().catch(() => undefined);
    }
  });

  // No server-sent stream: every answer comes back with its request.
  fastify.get("/mcp", { preHandler, schema: hide }, async (_req, reply) =>
    reply.code(405).header("Allow", "POST, DELETE").send({ error: "This server sends no stream; use POST." }),
  );

  fastify.delete("/mcp", { preHandler, schema: hide }, async (req, reply) => {
    const id = req.headers[SESSION_HEADER];
    if (typeof id !== "string" || sessions.get(id)?.userId !== (req.user?.id ?? null)) {
      return rpcError(reply, 404, -32001, "Session not found.");
    }
    await end(id);
    return reply.code(200).send();
  });
}
