// One connection to one tool server, through the official MCP SDK's Client:
// Streamable HTTP for the servers configured in Settings, an in-memory pair
// for the built-in fixture server of the scripted demo. Opened when first
// needed and closed by its owner (a chat run, a Settings test), so no
// connection outlives the request it was made for.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { redact, type FetchFn } from "../ai/settings.js";
import { TOOL_SERVER_LIMITS, type ToolServerLimits } from "./rules.js";

/** A server the assistant can reach: a configured one, or the built-in fixture. */
export interface ToolServerTarget {
  id: string;
  name: string;
  /** Streamable HTTP address (a configured server). */
  url?: string;
  /** Its bearer key, opened; only ever sent to `url`. */
  key?: string;
  /** In process (the scripted demo's fixture server): a new MCP server per connection. */
  inProcess?: () => McpServer;
}

/** Why a server could not be used, in one plain sentence without the key. */
export class ToolServerError extends Error {
  constructor(
    readonly kind: "timeout" | "unreachable" | "refused" | "redirect" | "protocol" | "aborted",
    message: string,
  ) {
    super(message);
    this.name = "ToolServerError";
  }
}

/** Only what the app reads of a tools/list page; each tool is checked on its own (rules.ts), so one bad tool does not sink the list. */
const ToolListPage = z.object({ tools: z.array(z.unknown()), nextCursor: z.string().optional() }).passthrough();
/** Only what the app reads of a tools/call answer; an output schema the server declares is not enforced here. */
const CallAnswer = z
  .object({ content: z.array(z.unknown()).optional(), structuredContent: z.unknown().optional(), isError: z.boolean().optional() })
  .passthrough();
export type CallAnswer = z.infer<typeof CallAnswer>;

const CLIENT_INFO = { name: "there-and-back", version: "0.0.0" };

export interface ConnectionOptions {
  /** The fetch every HTTP request goes through; redirects are refused whatever it does. */
  fetch?: FetchFn;
  limits?: ToolServerLimits;
}

/**
 * A fetch that refuses every redirect, so the bearer key in the
 * Authorization header can never follow one to another address. The SDK's
 * transport is built on it; its own "follow within the origin" rule never
 * gets a redirect to follow.
 */
export function keyFetch(base: FetchFn): (url: string | URL, init?: RequestInit) => Promise<Response> {
  return (url, init) => base(String(url), { ...init, redirect: "error" });
}

export class ToolServerConnection {
  private client: Client | null = null;
  private opening: Promise<Client> | null = null;
  private transport: Transport | null = null;
  private serverSide: { close(): Promise<void> } | null = null;
  private closed = false;
  private readonly limits: ToolServerLimits;
  private readonly fetchImpl: FetchFn;

  constructor(
    readonly target: ToolServerTarget,
    options: ConnectionOptions = {},
  ) {
    this.limits = options.limits ?? TOOL_SERVER_LIMITS;
    this.fetchImpl = options.fetch ?? ((url, init) => fetch(url, init));
  }

  private async connect(signal?: AbortSignal): Promise<Client> {
    const client = new Client(CLIENT_INFO, { capabilities: {} });
    // Transport hiccups (a refused long-lived GET stream, say) also fail the request that needs them; that is where they are reported.
    client.onerror = () => undefined;
    let transport: Transport;
    if (this.target.inProcess) {
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      const server = this.target.inProcess();
      await server.connect(serverSide);
      this.serverSide = server;
      transport = clientSide;
    } else {
      transport = new StreamableHTTPClientTransport(new URL(this.target.url!), {
        fetch: keyFetch(this.fetchImpl),
        requestInit: {
          redirect: "error",
          ...(this.target.key ? { headers: { Authorization: `Bearer ${this.target.key}` } } : {}),
        },
        // No reconnecting in the background: a connection lives for one run.
        reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 1000, maxReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1 },
      });
    }
    this.transport = transport;
    await client.connect(transport, { timeout: this.limits.connectTimeoutMs, ...(signal ? { signal } : {}) });
    return client;
  }

  /** The connected client; connects on first use. */
  private async open(signal?: AbortSignal): Promise<Client> {
    if (this.closed) throw new ToolServerError("aborted", "The connection to the tool server was closed.");
    if (this.client) return this.client;
    this.opening ??= this.connect(signal).then(
      (client) => {
        this.client = client;
        return client;
      },
      (err: unknown) => {
        this.opening = null;
        throw this.explain(err, "connect");
      },
    );
    return this.opening;
  }

  /** Every tool the server lists, unchecked, following pages up to the limit. */
  async listTools(signal?: AbortSignal): Promise<unknown[]> {
    const client = await this.open(signal);
    const tools: unknown[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < this.limits.maxListPages; page++) {
      let answer: z.infer<typeof ToolListPage>;
      try {
        answer = await client.request({ method: "tools/list", params: cursor ? { cursor } : {} }, ToolListPage, {
          timeout: this.limits.listTimeoutMs,
          ...(signal ? { signal } : {}),
        });
      } catch (err) {
        throw this.explain(err, "list");
      }
      tools.push(...answer.tools);
      cursor = answer.nextCursor;
      // A little over the per-server limit is enough to say some were left out.
      if (!cursor || tools.length > this.limits.maxToolsPerServer) break;
    }
    return tools;
  }

  /** One tools/call. Transport failures and timeouts throw a ToolServerError; the tool's own error comes back as `isError`. */
  async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<CallAnswer> {
    const client = await this.open(signal);
    try {
      return await client.request({ method: "tools/call", params: { name, arguments: args } }, CallAnswer, {
        timeout: this.limits.callTimeoutMs,
        ...(signal ? { signal } : {}),
      });
    } catch (err) {
      throw this.explain(err, "call");
    }
  }

  /** Ends the session on the server (best effort) and closes the transport. Safe to call twice. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const transport = this.transport;
    if (transport instanceof StreamableHTTPClientTransport && this.client) {
      // A polite DELETE so the server can drop its session; never waited on for long.
      await Promise.race([transport.terminateSession().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 2_000).unref())]);
    }
    await this.client?.close().catch(() => undefined);
    await transport?.close().catch(() => undefined);
    await this.serverSide?.close().catch(() => undefined);
    this.client = null;
  }

  /** Any failure as a ToolServerError whose message is one plain sentence, with the key taken out. */
  explain(err: unknown, step: "connect" | "list" | "call"): ToolServerError {
    if (err instanceof ToolServerError) return err;
    const key = this.target.key;
    const e = err as { name?: string; message?: string; code?: unknown; cause?: { message?: unknown; code?: unknown } } | null;
    const what = step === "connect" ? "connecting" : step === "list" ? "listing its tools" : "running the tool";
    const host = this.host();
    if (e instanceof McpError && e.code === ErrorCode.RequestTimeout) {
      const ms = step === "connect" ? this.limits.connectTimeoutMs : step === "list" ? this.limits.listTimeoutMs : this.limits.callTimeoutMs;
      const span = ms >= 1000 ? `${Math.round(ms / 1000)} seconds` : `${ms} ms`;
      return new ToolServerError("timeout", `The tool server did not answer within ${span} (${what}).`);
    }
    if (e?.name === "AbortError" || (e instanceof McpError && /abort/i.test(e.message))) {
      return new ToolServerError("aborted", "The request to the tool server was stopped.");
    }
    const status = typeof e?.code === "number" && e.code >= 100 && e.code < 600 ? e.code : undefined;
    if (status === 401 || status === 403) {
      return new ToolServerError("refused", key ? `The tool server refused the key (HTTP ${status}).` : `The tool server asks for a key (HTTP ${status}).`);
    }
    const causeText = typeof e?.cause?.message === "string" ? e.cause.message : "";
    const text = redact([e?.message ?? String(err), causeText].filter(Boolean).join(": "), key);
    if (/redirect/i.test(text)) {
      return new ToolServerError("redirect", "The tool server answered with a redirect; it is refused so the key does not go to another address.");
    }
    if (status !== undefined) return new ToolServerError("protocol", `The tool server answered with an error (HTTP ${status}) while ${what}.`);
    if (e instanceof McpError) return new ToolServerError("protocol", `The tool server answered with an error while ${what}: ${text}`);
    if (step === "connect" || /fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|socket|network/i.test(text)) {
      return new ToolServerError("unreachable", `Could not reach the tool server at ${host}: ${text}`);
    }
    return new ToolServerError("protocol", `The tool server failed while ${what}: ${text}`);
  }

  private host(): string {
    if (!this.target.url) return "this app (built in)";
    try {
      return new URL(this.target.url).host;
    } catch {
      return "its address";
    }
  }
}
