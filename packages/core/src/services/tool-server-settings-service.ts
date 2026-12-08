/**
 * Settings → Tool servers (decision 53): the MCP servers whose tools the
 * assistant may use, stored in the database and changed from the web app,
 * built like Settings → AI (decision 43).
 *
 * Keys are write-only: taken in, stored encrypted with the server's
 * SECRETS_KEY (secrets/box.ts) and bound to their row, opened only to
 * connect to that row's address, and never returned, logged or put in an
 * error message. Answers say `hasKey`.
 *
 * Deliberately NOT part of `Services` and without a tool in the registry:
 * no tool's context reaches it, so neither MCP clients nor the assistant
 * can add a server (a place the trip would be sent to) or learn about keys.
 */
import { randomUUID } from "node:crypto";
import { checkAddress, type FetchFn } from "../ai/settings.js";
import type { StoredToolServer, ToolServerRepository } from "../repositories/tool-server-repository.js";
import {
  SecretsUnavailableError,
  UNREADABLE_KEY,
  toolServerKeyPlace,
  type Opened,
  type SecretsBox,
  type SecretsKeyState,
} from "../secrets/box.js";
import { ToolServerConnection, type ToolServerTarget } from "../tool-servers/client.js";
import type { AssistantTools, ToolServerStatus } from "../tool-servers/live.js";
import { TOOL_SERVER_LIMITS, checkTools, type ToolServerLimits } from "../tool-servers/rules.js";
import { TOOLS } from "../tools/index.js";

export type ToolServerSettingsErrorCode = "invalid_input" | "not_found" | "conflict";

/** A refused change, in words for the person who made it. Never carries a key. */
export class ToolServerSettingsError extends Error {
  constructor(
    readonly code: ToolServerSettingsErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ToolServerSettingsError";
  }
}

export interface ToolServerInput {
  name?: string;
  /** The server's streamable HTTP address, e.g. https://gateway.example/mcp. */
  url?: string;
  /** A new bearer key; null removes the saved one; absent keeps it. */
  apiKey?: string | null;
  enabled?: boolean;
}

/** What Test runs against: a saved server, what is being typed, or both. */
export interface ToolServerProbe {
  /** A saved server; the other fields, when given, replace its values for this test only. */
  serverId?: string;
  url?: string;
  /** Just typed; null = without a key; absent = the saved key. */
  apiKey?: string | null;
}

export interface ToolServerView {
  id: string;
  name: string;
  url: string;
  hasKey: boolean;
  /** Why a saved key cannot be used, in one sentence; null when it can (or there is none). */
  keyProblem: string | null;
  /** Said when a key would travel over plain http to a public address. */
  warning: string | null;
  enabled: boolean;
  /** The last contact with it (a chat or a Test) since the server started. */
  status: ToolServerStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface ToolServersView {
  /** Whether keys can be saved (a usable SECRETS_KEY) and, if not, the sentence to show. Never the secret. */
  secrets: { state: SecretsKeyState; canSaveKeys: boolean; notice: string | null };
  /** AI_PROVIDER=scripted: the demo's built-in fixture server, shown read-only. */
  builtIn: { name: string; message: string } | null;
  servers: ToolServerView[];
}

export interface ToolServerTestResult {
  ok: boolean;
  message: string;
  /** The tools the assistant would get from it. */
  tools: string[];
}

const MAX_NAME = 80;
const MAX_KEY = 2000;

export const BUILT_IN_NOTE =
  "AI_PROVIDER=scripted is set on this server: the demo script also gets a built-in tool server with fixed UK search results, after the servers here.";

/** Settings' sentence about the secret; null when keys can be saved. */
export function toolServerSecretsNotice(state: SecretsKeyState): string | null {
  if (state === "missing") return "Keys cannot be saved: this server has no SECRETS_KEY. Tool servers without a key still work.";
  if (state === "invalid") return "Keys cannot be saved: this server's SECRETS_KEY is not 32 bytes in base64. Tool servers without a key still work.";
  return null;
}

export interface ToolServerSettingsOptions {
  fetch?: FetchFn;
  limits?: ToolServerLimits;
  /** The registry's tool names, which no server may take; core's TOOLS by default. */
  reserved?: ReadonlySet<string>;
  /** The built-in servers (the scripted demo's fixture), after the stored ones. */
  builtIn?: ToolServerTarget[];
}

export class ToolServerSettingsService {
  private readonly reserved: ReadonlySet<string>;
  private readonly builtIn: ToolServerTarget[];

  constructor(
    private readonly repo: ToolServerRepository,
    private readonly box: SecretsBox,
    readonly live: AssistantTools,
    private readonly options: ToolServerSettingsOptions = {},
  ) {
    this.reserved = options.reserved ?? new Set(TOOLS.map((t) => t.name));
    this.builtIn = options.builtIn ?? [];
  }

  // --- Keys ------------------------------------------------------------------------

  private seal(id: string, key: string): string {
    try {
      return this.box.seal(key, toolServerKeyPlace(id));
    } catch (err) {
      if (err instanceof SecretsUnavailableError) {
        throw new ToolServerSettingsError("conflict", toolServerSecretsNotice(err.state) ?? err.message);
      }
      throw err;
    }
  }

  private async openKey(server: StoredToolServer): Promise<Opened | null> {
    if (!server.hasKey) return null;
    const stored = await this.repo.storedKey(server.id);
    return stored === null ? null : this.box.open(stored, toolServerKeyPlace(server.id));
  }

  private async toView(s: StoredToolServer): Promise<ToolServerView> {
    const opened = await this.openKey(s);
    const check = checkAddress(s.url, s.hasKey);
    return {
      id: s.id,
      name: s.name,
      url: s.url,
      hasKey: s.hasKey,
      keyProblem: opened && !opened.ok ? UNREADABLE_KEY[opened.why] : null,
      warning: check.ok ? check.warning : null,
      enabled: s.enabled,
      status: this.live.status(s.id),
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
    };
  }

  // --- The snapshot ------------------------------------------------------------------

  /** The servers the assistant uses: the enabled ones whose key opens, in the order they were added, then the built-in ones. */
  async loadTargets(): Promise<ToolServerTarget[]> {
    const targets: ToolServerTarget[] = [];
    for (const server of await this.repo.list()) {
      if (!server.enabled) continue;
      const opened = await this.openKey(server);
      if (opened && !opened.ok) {
        this.live.log(`tool server "${server.name}" is left out: ${UNREADABLE_KEY[opened.why]}`);
        this.live.record(server.id, { error: UNREADABLE_KEY[opened.why] });
        continue;
      }
      targets.push({ id: server.id, name: server.name, url: server.url, ...(opened?.ok ? { key: opened.value } : {}) });
    }
    return [...targets, ...this.builtIn];
  }

  // --- Reading -------------------------------------------------------------------------

  async view(): Promise<ToolServersView> {
    const notice = toolServerSecretsNotice(this.box.state);
    return {
      secrets: { state: this.box.state, canSaveKeys: notice === null, notice },
      builtIn: this.builtIn.length ? { name: this.builtIn.map((b) => b.name).join(", "), message: BUILT_IN_NOTE } : null,
      servers: await Promise.all((await this.repo.list()).map((s) => this.toView(s))),
    };
  }

  // --- Changing ------------------------------------------------------------------------

  private async existing(id: string): Promise<StoredToolServer> {
    const found = await this.repo.find(id);
    if (!found) throw new ToolServerSettingsError("not_found", "That tool server does not exist (any more).");
    return found;
  }

  /** A typed key, checked; never echoed in the message. */
  private static checkKey(key: string): string {
    const trimmed = key.trim();
    if (!trimmed || trimmed.length > MAX_KEY || /\s/.test(trimmed)) {
      throw new ToolServerSettingsError("invalid_input", "The key should be pasted as the server gives it, without spaces.");
    }
    return trimmed;
  }

  /**
   * The address as it is stored: the same rules as a provider's (http(s),
   * no user name or password, no query or fragment). Kept as typed apart
   * from spaces around it, since an MCP endpoint may care about a trailing
   * slash and redirects are never followed.
   */
  private static checkUrl(url: string | undefined, withKey: boolean): string {
    const value = url?.trim() ?? "";
    if (!value) throw new ToolServerSettingsError("invalid_input", "A tool server needs its address, for example https://gateway.example/mcp.");
    const check = checkAddress(value, withKey);
    if (!check.ok) throw new ToolServerSettingsError("invalid_input", check.error.replace("https://api.openai.com/v1", "https://gateway.example/mcp"));
    return value;
  }

  private async checked(input: ToolServerInput, current: StoredToolServer | null) {
    const name = (input.name ?? current?.name ?? "").trim();
    if (!name || name.length > MAX_NAME) throw new ToolServerSettingsError("invalid_input", `The name has 1 to ${MAX_NAME} characters.`);
    const others = await this.repo.list();
    if (others.some((s) => s.name.toLowerCase() === name.toLowerCase() && s.id !== current?.id)) {
      throw new ToolServerSettingsError("conflict", `There is already a tool server named "${name}".`);
    }
    const key = typeof input.apiKey === "string" ? ToolServerSettingsService.checkKey(input.apiKey) : input.apiKey;
    const keyWillBeSet = key === undefined ? !!current?.hasKey : key !== null;
    const url = ToolServerSettingsService.checkUrl(input.url ?? current?.url, keyWillBeSet);
    if (input.enabled !== undefined && typeof input.enabled !== "boolean") {
      throw new ToolServerSettingsError("invalid_input", "Enabled is true or false.");
    }
    return { name, url, key, enabled: input.enabled };
  }

  async add(input: ToolServerInput): Promise<ToolServerView> {
    const { name, url, key, enabled } = await this.checked(input, null);
    // The id first: the key is sealed bound to it, and the row and its key go in one insert.
    const id = randomUUID();
    const created = await this.repo.create({ id, name, url, enabled: enabled ?? true, apiKey: key ? this.seal(id, key) : null });
    await this.live.reload();
    return this.toView(created);
  }

  async update(id: string, input: ToolServerInput): Promise<ToolServerView> {
    const current = await this.existing(id);
    const { name, url, key, enabled } = await this.checked(input, current);
    const updated = await this.repo.update(id, {
      name,
      url,
      ...(enabled === undefined ? {} : { enabled }),
      ...(key === undefined ? {} : { apiKey: key === null ? null : this.seal(id, key) }),
    });
    await this.live.reload();
    // A server that changed may answer differently now; its old state says nothing.
    if (url !== current.url || key !== undefined) this.live.forget(id);
    return this.toView(updated);
  }

  async remove(id: string): Promise<void> {
    await this.existing(id);
    await this.repo.delete(id);
    await this.live.reload();
  }

  // --- Test ------------------------------------------------------------------------------

  /**
   * Connects with the saved (or just-typed) settings, asks for the tool
   * list, and closes again. Answers ok with the tools the assistant would
   * get, or one plain sentence on what failed; never the key. Sends no
   * trip data.
   */
  async test(probe: ToolServerProbe): Promise<ToolServerTestResult> {
    const saved = probe.serverId ? await this.existing(probe.serverId) : null;
    let key: string | undefined;
    if (typeof probe.apiKey === "string") key = ToolServerSettingsService.checkKey(probe.apiKey);
    else if (probe.apiKey === undefined && saved) {
      const opened = await this.openKey(saved);
      if (opened && !opened.ok) return { ok: false, message: UNREADABLE_KEY[opened.why], tools: [] };
      key = opened?.ok ? opened.value : undefined;
    }
    const url = ToolServerSettingsService.checkUrl(probe.url ?? saved?.url, !!key);
    const name = saved?.name ?? "this server";
    // Only a test of exactly what is saved says something about the saved server.
    const asSaved = saved !== null && (probe.url === undefined || probe.url.trim() === saved.url) && probe.apiKey === undefined;

    const connection = new ToolServerConnection(
      { id: saved?.id ?? "test", name, url, ...(key ? { key } : {}) },
      { ...(this.options.fetch ? { fetch: this.options.fetch } : {}), limits: this.options.limits ?? TOOL_SERVER_LIMITS },
    );
    try {
      const raw = await connection.listTools();
      const checked = checkTools(name, raw, this.reserved, this.options.limits ?? TOOL_SERVER_LIMITS);
      for (const line of checked.skipped) this.live.log(line);
      const tools = checked.tools.map((t) => t.name);
      if (asSaved) this.live.record(saved.id, { tools });
      const left = checked.skipped.length ? ` ${checked.skipped.length} more ${checked.skipped.length === 1 ? "was" : "were"} left out (the server log says why).` : "";
      const message = tools.length
        ? `The server answered and offers ${tools.length} tool${tools.length === 1 ? "" : "s"}: ${tools.join(", ")}.${left}`
        : `The server answered but offers no tools the assistant can use.${left}`;
      return { ok: true, message, tools };
    } catch (err) {
      const error = connection.explain(err, "connect");
      if (asSaved) this.live.record(saved.id, { error: error.message });
      return { ok: false, message: error.message, tools: [] };
    } finally {
      await connection.close();
    }
  }
}
