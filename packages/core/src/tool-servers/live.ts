// The tool servers the assistant uses right now: a snapshot of Settings →
// Tool servers, read by the chat on every request and loaded again after
// each change there (as AssistantAi is for the AI provider), with the tool
// lists cached for a short while and each server's last known state for the
// Settings page.
import type { ToolSpec } from "../ai/provider.js";
import type { FetchFn } from "../ai/settings.js";
import type { ToolOutcome } from "../tools/types.js";
import { ToolServerConnection, ToolServerError, type ToolServerTarget } from "./client.js";
import { TOOL_SERVER_LIMITS, checkTools, wrapResult, type RemoteTool, type ToolServerLimits } from "./rules.js";

/** What Settings shows about a server: whether the last contact worked, and its tools. */
export interface ToolServerStatus {
  /** `unknown` until the server was asked once (by a chat or a Test). */
  state: "ok" | "unreachable" | "unknown";
  /** Why it is unreachable, in one sentence; null otherwise. */
  message: string | null;
  /** The tools the assistant gets from it, after the checks. */
  tools: string[];
  checkedAt: Date | null;
}

export const UNKNOWN_STATUS: ToolServerStatus = { state: "unknown", message: null, tools: [], checkedAt: null };

/**
 * What the agent loop needs from the tool servers in one run. It never
 * throws: a server that cannot be reached simply has no tools.
 */
export interface RemoteTools {
  /** The tools to offer the model, after the registry's: none named in `reserved`, each name once. */
  tools(options: { reserved: ReadonlySet<string>; signal?: AbortSignal }): Promise<ToolSpec[]>;
  /** Runs one of those tools. The result is wrapped as outside text; a failure is an outcome, not a throw. */
  call(name: string, args: unknown, signal?: AbortSignal): Promise<ToolOutcome>;
}

interface CachedList {
  at: number;
  tools: RemoteTool[];
  /** The skipped-tool lines, logged once per fetch, not on every run. */
  error: ToolServerError | null;
}

export interface AssistantToolsOptions {
  fetch?: FetchFn;
  limits?: ToolServerLimits;
  /** One line per event worth knowing (a server down, a tool left out). Never carries a key. */
  log?: (line: string) => void;
  now?: () => number;
}

/** The live snapshot: which servers, their cached tool lists, their states. */
export class AssistantTools {
  private targetList: ToolServerTarget[] = [];
  private cache = new Map<string, CachedList>();
  private states = new Map<string, ToolServerStatus>();
  private generation = 0;
  private readonly limits: ToolServerLimits;
  private readonly now: () => number;
  private logLine: (line: string) => void;

  constructor(
    private readonly load: () => Promise<ToolServerTarget[]>,
    private readonly options: AssistantToolsOptions = {},
  ) {
    this.limits = options.limits ?? TOOL_SERVER_LIMITS;
    this.now = options.now ?? Date.now;
    this.logLine = options.log ?? (() => undefined);
  }

  /** Where log lines go; the server points it at its logger once that exists. */
  setLog(log: (line: string) => void): void {
    this.logLine = log;
  }

  log(line: string): void {
    try {
      this.logLine(line);
    } catch {
      // A failing logger must not break a chat.
    }
  }

  /** Read the stored settings again. Tool lists are fetched afresh from then on. */
  async reload(): Promise<void> {
    const targets = await this.load();
    this.generation += 1;
    this.targetList = targets;
    this.cache.clear();
    // Keep what is known about servers that are still there and unchanged in name.
    const keep = new Set(targets.map((t) => t.id));
    for (const id of [...this.states.keys()]) if (!keep.has(id)) this.states.delete(id);
  }

  targets(): readonly ToolServerTarget[] {
    return this.targetList;
  }

  status(id: string): ToolServerStatus {
    return this.states.get(id) ?? UNKNOWN_STATUS;
  }

  /** Records what a contact with a server showed (a chat's tools/list, a Test). */
  record(id: string, outcome: { tools: string[] } | { error: string }): void {
    this.states.set(
      id,
      "error" in outcome
        ? { state: "unreachable", message: outcome.error, tools: [], checkedAt: new Date(this.now()) }
        : { state: "ok", message: null, tools: outcome.tools, checkedAt: new Date(this.now()) },
    );
  }

  /** Drops what is known about a server (its address or key changed). */
  forget(id: string): void {
    this.states.delete(id);
  }

  /** One line for the start-up log: names and hosts, never a key. */
  describe(): string {
    if (this.targetList.length === 0) return "tools: no tool servers (add one in the app under Settings → Tool servers)";
    const names = this.targetList.map((t) => `"${t.name}" (${t.url ? new URL(t.url).host : "built in"})`);
    return `tools: ${names.join(", ")}`;
  }

  /** The tools and the connections for one chat run. Close it when the run ends. */
  session(): ToolServerSession {
    return new ToolServerSession(this, this.targetList, this.generation, this.options);
  }

  /** A cached tool list for this snapshot that is still fresh, if any. */
  cached(target: ToolServerTarget, generation: number): CachedList | undefined {
    if (generation !== this.generation) return undefined;
    const hit = this.cache.get(target.id);
    if (!hit) return undefined;
    const ttl = hit.error ? this.limits.failureTtlMs : this.limits.listTtlMs;
    return this.now() - hit.at < ttl ? hit : undefined;
  }

  remember(target: ToolServerTarget, generation: number, entry: Omit<CachedList, "at">): void {
    // A list fetched before a change in Settings belongs to the old snapshot.
    if (generation !== this.generation) return;
    this.cache.set(target.id, { ...entry, at: this.now() });
  }

  get limitsInUse(): ToolServerLimits {
    return this.limits;
  }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * One run's view of the tool servers: which remote tool belongs to which
 * server, and one connection per server, opened when first needed and
 * closed with `close()`.
 */
export class ToolServerSession implements RemoteTools {
  private readonly connections = new Map<string, ToolServerConnection>();
  private readonly owner = new Map<string, ToolServerTarget>();
  private closed = false;

  constructor(
    private readonly live: AssistantTools,
    private readonly targets: readonly ToolServerTarget[],
    private readonly generation: number,
    private readonly options: AssistantToolsOptions,
  ) {}

  private connection(target: ToolServerTarget): ToolServerConnection {
    let conn = this.connections.get(target.id);
    if (!conn) {
      conn = new ToolServerConnection(target, { ...(this.options.fetch ? { fetch: this.options.fetch } : {}), limits: this.live.limitsInUse });
      this.connections.set(target.id, conn);
    }
    return conn;
  }

  /** One server's checked tools, from the cache or by asking it. Never throws. */
  private async list(target: ToolServerTarget, reserved: ReadonlySet<string>, signal?: AbortSignal): Promise<RemoteTool[]> {
    const hit = this.live.cached(target, this.generation);
    if (hit) return hit.error ? [] : hit.tools.filter((t) => !reserved.has(t.name));
    try {
      const raw = await this.connection(target).listTools(signal);
      const checked = checkTools(target.name, raw, reserved, this.live.limitsInUse);
      for (const line of checked.skipped) this.live.log(line);
      this.live.remember(target, this.generation, { tools: checked.tools, error: null });
      this.live.record(target.id, { tools: checked.tools.map((t) => t.name) });
      return checked.tools;
    } catch (err) {
      const error = err instanceof ToolServerError ? err : new ToolServerError("protocol", "The tool server failed.");
      // A run that was stopped says nothing about the server.
      if (error.kind === "aborted" || signal?.aborted) return [];
      this.live.log(`tool server "${target.name}" is unreachable, the assistant goes on without its tools: ${error.message}`);
      this.live.remember(target, this.generation, { tools: [], error });
      this.live.record(target.id, { error: error.message });
      return [];
    }
  }

  async tools(options: { reserved: ReadonlySet<string>; signal?: AbortSignal }): Promise<ToolSpec[]> {
    if (this.closed) return [];
    // All servers at once: a slow one does not wait behind another.
    const lists = await Promise.all(this.targets.map((t) => this.list(t, options.reserved, options.signal)));
    const specs: ToolSpec[] = [];
    this.owner.clear();
    lists.forEach((tools, i) => {
      const target = this.targets[i]!;
      for (const tool of tools) {
        const first = this.owner.get(tool.name);
        if (first) {
          // Servers are in the order they were added: the first one keeps the name.
          this.live.log(`tool server "${target.name}": left out tool "${tool.name}": the tool server "${first.name}" already offers one of that name.`);
          continue;
        }
        this.owner.set(tool.name, target);
        specs.push({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema });
      }
    });
    return specs;
  }

  has(name: string): boolean {
    return this.owner.has(name);
  }

  async call(name: string, args: unknown, signal?: AbortSignal): Promise<ToolOutcome> {
    const target = this.owner.get(name);
    if (!target) return { ok: false, error: { code: "not_found", message: `Unknown tool: ${name}.` } };
    if (args !== undefined && args !== null && !isPlainObject(args)) {
      return { ok: false, error: { code: "invalid_input", message: `The input for ${name} must be an object.` } };
    }
    try {
      const answer = await this.connection(target).callTool(name, (args ?? {}) as Record<string, unknown>, signal);
      const wrapped = wrapResult(target.name, answer);
      if (answer.isError) {
        // The tool's own words go to the model only, wrapped like any result; people see a plain sentence.
        return { ok: false, error: { code: "tool_error", message: `The tool ${name} from "${target.name}" reported an error.`, details: wrapped } };
      }
      return { ok: true, result: wrapped };
    } catch (err) {
      const error = err instanceof ToolServerError ? err : new ToolServerError("protocol", "The tool server failed.");
      if (error.kind !== "aborted") {
        this.live.log(`tool server "${target.name}": ${name} failed: ${error.message}`);
        if (error.kind !== "timeout") this.live.record(target.id, { error: error.message });
      }
      return { ok: false, error: { code: "unavailable", message: `${error.message} The tool ${name} is not available right now.` } };
    }
  }

  /** Closes every connection this run opened. */
  async close(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.connections.values()].map((c) => c.close()));
    this.connections.clear();
  }
}
