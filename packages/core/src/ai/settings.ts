/**
 * The assistant's AI provider, from the settings stored in the database
 * (Settings → AI, decision 42): the rules that do not touch the database,
 * the provider clients built from a stored provider, and the live snapshot
 * the chat reads on every request. Ported from clock-compass
 * (packages/core/src/ai/settings.ts), with one job, the assistant.
 */
import { AnthropicProvider, DEFAULT_ANTHROPIC_MODEL } from "./anthropic-provider.js";
import { OpenAiCompatibleProvider } from "./openai-compatible-provider.js";
import { AiProviderError, type AiProvider, type AssistantTurnEvent, type AssistantTurnRequest } from "./provider.js";

export const PROVIDER_KINDS = ["anthropic", "openai-compatible"] as const;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];

/** Offered under the model field of an Anthropic provider; any other name may be typed. */
export const ANTHROPIC_MODEL_SUGGESTIONS = [DEFAULT_ANTHROPIC_MODEL, "claude-sonnet-5-5", "claude-haiku-5-5"] as const;

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

/** A fetch that refuses redirects, so a key never follows one to another host. */
export const noRedirectFetch: FetchFn = (url, init) => fetch(url, { ...init, redirect: "error" });

// --- Keys --------------------------------------------------------------------

/** Longest provider text passed on to a person. */
export const MAX_PROVIDER_MESSAGE = 200;

/** A provider's text with the key taken out, wherever it appears, on one line and cut short. */
export function redact(text: string, key: string | null | undefined): string {
  const clean = (key ? text.split(key).join("[key]") : text).replace(/\s+/g, " ").trim();
  return clean.length > MAX_PROVIDER_MESSAGE ? `${clean.slice(0, MAX_PROVIDER_MESSAGE)}…` : clean;
}

// --- Addresses -----------------------------------------------------------------

/** Whether a host is this machine or the home network. */
export function isLocalHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".lan")) return true;
  if (!host.includes(".") && !host.includes(":")) return true; // a bare name on the home network ("ollama")
  if (host === "::1" || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80:")) return true;
  const ip = host.split(".").map(Number);
  if (ip.length !== 4 || ip.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = ip as [number, number, number, number];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
}

export type AddressCheck = { ok: true; address: string; warning: string | null } | { ok: false; error: string };

/**
 * The endpoint address check. Refused: anything but http(s), a user name or
 * password in it, a query or fragment, more than 2,000 characters. Allowed:
 * localhost, the home network and plain http (local models live there).
 * Warned: a key sent over plain http to a public address.
 */
export function checkAddress(address: string, withKey: boolean): AddressCheck {
  if (address.length > 2000) return { ok: false, error: "The address is longer than 2,000 characters." };
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return { ok: false, error: "The address is not a URL (for example https://api.openai.com/v1)." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, error: "The address must start with http:// or https://." };
  }
  if (url.username || url.password) return { ok: false, error: "Put the key in the key field, not in the address." };
  if (url.search || url.hash) return { ok: false, error: "The address cannot have a query (?…) or a fragment (#…)." };
  const warning =
    url.protocol === "http:" && withKey && !isLocalHost(url.hostname)
      ? "The key would travel unencrypted: this address uses plain http and is not on this machine or the home network."
      : null;
  return { ok: true, address: address.replace(/\/+$/, ""), warning };
}

// --- Provider clients ------------------------------------------------------------

/** What it takes to build a client: a provider as stored, its opened key, the model. */
export interface ProviderSpec {
  kind: ProviderKind;
  baseUrl: string | null;
  /** The opened key; undefined for a provider without one. */
  key: string | undefined;
  model: string;
  maxTokens?: number | null;
  /** Defaults to a fetch that refuses redirects. */
  fetch?: FetchFn;
  /** The connection test turns the SDK's retries off. */
  maxRetries?: number;
}

/**
 * Wraps a provider so that what it throws is safe to log and to show: an
 * AiProviderError whose message has the key taken out and no `cause` that
 * could carry the request. Vendor errors can quote what was sent.
 */
export class KeySafeProvider implements AiProvider {
  constructor(
    private readonly inner: AiProvider,
    private readonly key: string | undefined,
  ) {}

  get id(): string {
    return this.inner.id;
  }

  async *assistantTurn(request: AssistantTurnRequest): AsyncIterable<AssistantTurnEvent> {
    try {
      yield* this.inner.assistantTurn(request);
    } catch (err) {
      throw safeError(err, this.key);
    }
  }
}

/** The HTTP status a provider error carries, if any (ours or the Anthropic SDK's). */
export function statusOf(err: unknown): number | undefined {
  const status = (err as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : undefined;
}

/** Any error from a provider call, as an AiProviderError without the key. */
export function safeError(err: unknown, key: string | undefined): AiProviderError {
  if (err instanceof AiProviderError && !key) return err;
  const e = err as { name?: string; message?: string; error?: { error?: { message?: unknown } }; cause?: { message?: unknown } };
  // The Anthropic SDK puts the API's own sentence in `error.error.message`.
  const apiMessage = typeof e?.error?.error?.message === "string" ? e.error.error.message : undefined;
  const causeMessage = typeof e?.cause?.message === "string" ? e.cause.message : undefined;
  const text = apiMessage ?? [e?.message, causeMessage].filter(Boolean).join(": ");
  const safe = new AiProviderError(redact(text || "The AI provider failed.", key), statusOf(err));
  if (e?.name === "AbortError" || e?.name === "APIUserAbortError" || e?.name === "TimeoutError") safe.name = e.name;
  return safe;
}

/** A client for one stored provider and model. Every error it throws is key-safe. */
export function buildProvider(spec: ProviderSpec): AiProvider {
  const fetchImpl = spec.fetch ?? noRedirectFetch;
  const maxTokens = spec.maxTokens ?? undefined;
  const inner: AiProvider =
    spec.kind === "anthropic"
      ? new AnthropicProvider({
          apiKey: spec.key ?? "",
          model: spec.model,
          ...(spec.baseUrl ? { baseUrl: spec.baseUrl } : {}),
          ...(maxTokens ? { maxTokens } : {}),
          fetch: fetchImpl as typeof fetch,
          ...(spec.maxRetries !== undefined ? { maxRetries: spec.maxRetries } : {}),
        })
      : new OpenAiCompatibleProvider({
          baseUrl: spec.baseUrl ?? "",
          model: spec.model,
          ...(spec.key ? { apiKey: spec.key } : {}),
          ...(maxTokens ? { maxTokens } : {}),
          fetch: fetchImpl,
        });
  return new KeySafeProvider(inner, spec.key);
}

// --- The live snapshot -------------------------------------------------------------

/** What the assistant runs on right now. */
export interface AssistantChoice {
  provider: AiProvider;
  /** "anthropic" | "openai-compatible" | "scripted" */
  kind: string;
  /** The provider's name in Settings → AI; "Demo script" for the override. */
  providerName: string;
  /** null for the scripted demo. */
  model: string | null;
}

/** A loaded state: the choice, or why the assistant is off. */
export type AssistantState = { choice: AssistantChoice; off: null } | { choice: null; off: string };

/**
 * THE answer to "which provider does the assistant use?", read by the chat
 * on every request. Built from the stored settings and loaded again after
 * every change in Settings → AI (one server process), so a change applies to
 * the next message without a restart. `AI_PROVIDER=scripted` (tests) wins
 * over whatever is stored.
 */
export class AssistantAi {
  private state: AssistantState;

  constructor(
    private readonly load: () => Promise<AssistantState>,
    /** The scripted demo when AI_PROVIDER=scripted, else null. */
    readonly override: AiProvider | null = null,
    initialOff = "The AI settings have not been read yet.",
  ) {
    this.state = override
      ? { choice: { provider: override, kind: override.id, providerName: "Demo script", model: null }, off: null }
      : { choice: null, off: initialOff };
  }

  /** Read the stored settings again. */
  async reload(): Promise<void> {
    if (this.override) return;
    this.state = await this.load();
  }

  current(): AssistantChoice | null {
    return this.state.choice;
  }

  /** Why the assistant is off; null while it is on. */
  offReason(): string | null {
    return this.state.off;
  }

  /** One line for the start-up log: provider name, kind, model and host, never a key. */
  describe(): string {
    const c = this.state.choice;
    if (!c) return `ai: off (${this.state.off}) Configure it in the app under Settings → AI.`;
    if (c.kind === "scripted") return "ai: scripted (AI_PROVIDER=scripted: the built-in UK demo script, for tests; no model)";
    return `ai: ${c.kind} "${c.providerName}" (model ${c.model}), from Settings → AI`;
  }
}

/** An AssistantAi with one fixed provider, or none (tests): reloading changes nothing. */
export function fixedAssistantAi(provider: AiProvider | null): AssistantAi {
  const off = "No AI provider is configured.";
  return new AssistantAi(async () => ({ choice: null, off }), provider, off);
}

// --- Environment -------------------------------------------------------------------

/** The variables that used to configure the AI provider (decision 9, superseded). */
export const REMOVED_AI_ENV = ["AI_PROVIDER", "AI_API_KEY", "AI_MODEL", "AI_BASE_URL", "AI_MAX_TOKENS"] as const;

export interface AiEnv {
  /** AI_PROVIDER=scripted: the demo script wins over the stored settings. */
  scripted: boolean;
  /** The one start-up warning when an old variable is set; null when none is. */
  warning: string | null;
}

/**
 * What the environment still says about AI: only `AI_PROVIDER=scripted`, the
 * demo script the browser tests run on. Any other old variable is no longer
 * read, and the server says so once at start-up (names only, never a value).
 */
export function readAiEnv(env: NodeJS.ProcessEnv): AiEnv {
  const set = (name: string) => (env[name]?.trim() ?? "") !== "";
  const scripted = env.AI_PROVIDER?.trim().toLowerCase() === "scripted";
  const ignored = REMOVED_AI_ENV.filter((name) => set(name) && !(name === "AI_PROVIDER" && scripted));
  const warning = ignored.length
    ? `${ignored.join(", ")} ${ignored.length === 1 ? "is" : "are"} set but no longer read: AI is configured in the app under Settings → AI. ` +
      "Remove " +
      (ignored.length === 1 ? "it" : "them") +
      " from the environment (only AI_PROVIDER=scripted, the demo for tests, is still read)."
    : null;
  return { scripted, warning };
}
