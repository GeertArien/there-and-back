/**
 * Settings → AI (decision 42): the assistant's providers and which one it
 * uses, stored in the database and changed from the web app. Ported from
 * clock-compass's ai-settings-service.ts, with one job (the assistant), no
 * data switches and no ChatGPT sign-in.
 *
 * Keys are write-only: taken in, stored encrypted with the server's
 * SECRETS_KEY (secrets/box.ts), opened only to build a provider client, and
 * never returned, logged or put in an error message. Answers say `hasKey`.
 *
 * This service is deliberately NOT part of `Services` and has no tool in the
 * tool registry: a tool's context cannot reach it, so neither MCP clients
 * nor the in-app assistant can change where the owners' data is sent or
 * learn anything about the keys.
 */
import { randomUUID } from "node:crypto";
import { DEFAULT_ANTHROPIC_MODEL } from "../ai/anthropic-provider.js";
import type { AssistantTurnEvent } from "../ai/provider.js";
import {
  ANTHROPIC_MODEL_SUGGESTIONS,
  PROVIDER_KINDS,
  buildProvider,
  checkAddress,
  noRedirectFetch,
  redact,
  safeError,
  statusOf,
  type AssistantAi,
  type AssistantState,
  type FetchFn,
  type ProviderKind,
} from "../ai/settings.js";
import type { AiSettingsRepository, StoredAssistant, StoredProvider } from "../repositories/ai-settings-repository.js";
import {
  SecretsUnavailableError,
  UNREADABLE_KEY,
  providerKeyPlace,
  secretsNotice,
  type Opened,
  type SecretsBox,
  type SecretsKeyState,
} from "../secrets/box.js";

export type AiSettingsErrorCode = "invalid_input" | "not_found" | "conflict";

/** A refused change, in words for the person who made it. Never carries a key. */
export class AiSettingsError extends Error {
  constructor(
    readonly code: AiSettingsErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "AiSettingsError";
  }
}

export interface ProviderInput {
  name?: string;
  kind?: string;
  /** The endpoint address; null or "" removes it. */
  baseUrl?: string | null;
  /** A new key; null removes the stored one; absent keeps it. */
  apiKey?: string | null;
}

export interface AssistantInput {
  /** null turns the assistant off. */
  providerId: string | null;
  /** Required for openai-compatible; Anthropic defaults to claude-opus-5-5. */
  model?: string | null;
  maxTokens?: number | null;
}

/** What the test and the model list run against: a stored provider, what is being typed, or both. */
export interface ProbeInput {
  /** A saved provider; the other fields, when given, replace its values for this probe only. */
  providerId?: string;
  kind?: string;
  baseUrl?: string | null;
  /** Just typed; null = test without a key; absent = the saved key. */
  apiKey?: string | null;
  model?: string | null;
}

export interface ProviderView {
  id: string;
  name: string;
  kind: ProviderKind;
  baseUrl: string | null;
  hasKey: boolean;
  /** Why a saved key cannot be used, in one sentence; null when it can (or there is none). */
  keyProblem: string | null;
  /** Said when a key would travel over plain http to a public address. */
  warning: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AiSettingsView {
  /** Whether keys can be saved (a usable SECRETS_KEY) and, if not, the sentence to show. Never the secret. */
  secrets: { state: SecretsKeyState; canSaveKeys: boolean; notice: string | null };
  /** AI_PROVIDER=scripted on this server: shown read-only, it wins over the choice below. */
  override: { provider: "scripted"; message: string } | null;
  providers: ProviderView[];
  /** The stored choice; null = the assistant is off. */
  assistant: (StoredAssistant & { providerName: string }) | null;
  /** Whether the assistant can run now, and if not, why (one sentence). */
  status: { available: boolean; message: string };
  suggestions: { anthropicModels: string[] };
}

export interface ProbeResult {
  ok: boolean;
  message: string;
}

const MAX_NAME = 80;
const MAX_KEY = 1000;
const MAX_MODEL = 200;
const MAX_TOKENS = 1_000_000;
const TEST_TIMEOUT_MS = 30_000;
const MODELS_TIMEOUT_MS = 15_000;

/** The probe's own prompt: no trip data, a reply of one word. */
const TEST_SYSTEM = "This is a connection test from a holiday planner. Reply with the single word OK.";

const SCRIPTED_NOTE =
  "AI_PROVIDER=scripted is set on this server: the assistant runs the built-in demo script, whatever is chosen here. Remove it from the environment to use these settings.";

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "the address";
  }
}

/**
 * The settings service. `assistant` is the live snapshot the chat reads; it
 * is loaded again after every change, so no restart is needed.
 */
export class AiSettingsService {
  private readonly fetchImpl: FetchFn;

  constructor(
    private readonly repo: AiSettingsRepository,
    private readonly box: SecretsBox,
    readonly assistant: AssistantAi,
    options: { fetch?: FetchFn } = {},
  ) {
    this.fetchImpl = options.fetch ?? noRedirectFetch;
  }

  // --- Keys ------------------------------------------------------------------------

  /** A key in its stored form, bound to its provider; refused without a valid secret. */
  private seal(providerId: string, key: string): string {
    try {
      return this.box.seal(key, providerKeyPlace(providerId));
    } catch (err) {
      if (err instanceof SecretsUnavailableError) throw new AiSettingsError("conflict", err.message);
      throw err;
    }
  }

  /** A provider's saved key, opened; null when it has none. */
  private async openKey(provider: StoredProvider): Promise<Opened | null> {
    if (!provider.hasKey) return null;
    const stored = await this.repo.storedKey(provider.id);
    return stored === null ? null : this.box.open(stored, providerKeyPlace(provider.id));
  }

  private async toView(p: StoredProvider): Promise<ProviderView> {
    const opened = await this.openKey(p);
    const check = p.baseUrl ? checkAddress(p.baseUrl, p.hasKey) : null;
    return {
      id: p.id,
      name: p.name,
      kind: p.kind as ProviderKind,
      baseUrl: p.baseUrl,
      hasKey: p.hasKey,
      keyProblem: opened && !opened.ok ? UNREADABLE_KEY[opened.why] : null,
      warning: check?.ok ? check.warning : null,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    };
  }

  // --- The snapshot ------------------------------------------------------------------

  /** What the assistant should run on, from the stored settings: the snapshot's loader. */
  async loadAssistant(): Promise<AssistantState> {
    const choice = await this.repo.getAssistant();
    if (!choice) return { choice: null, off: "No AI provider is chosen for the assistant." };
    const provider = await this.repo.findProvider(choice.providerId);
    if (!provider) return { choice: null, off: "The provider chosen for the assistant no longer exists." };
    const opened = await this.openKey(provider);
    if (opened && !opened.ok) return { choice: null, off: `${provider.name}: ${UNREADABLE_KEY[opened.why]}` };
    const key = opened?.ok ? opened.value : undefined;
    if (provider.kind === "anthropic" && !key) return { choice: null, off: `${provider.name} has no key.` };
    return {
      off: null,
      choice: {
        provider: buildProvider({
          kind: provider.kind as ProviderKind,
          baseUrl: provider.baseUrl,
          key,
          model: choice.model,
          maxTokens: choice.maxTokens,
          fetch: this.fetchImpl,
        }),
        kind: provider.kind,
        providerName: provider.name,
        model: choice.model,
      },
    };
  }

  // --- Reading -------------------------------------------------------------------------

  async view(): Promise<AiSettingsView> {
    const providers = await this.repo.listProviders();
    const stored = await this.repo.getAssistant();
    const chosen = stored ? providers.find((p) => p.id === stored.providerId) : undefined;
    const current = this.assistant.current();
    const notice = secretsNotice(this.box.state);
    return {
      secrets: { state: this.box.state, canSaveKeys: notice === null, notice },
      override: this.assistant.override ? { provider: "scripted", message: SCRIPTED_NOTE } : null,
      providers: await Promise.all(providers.map((p) => this.toView(p))),
      assistant: stored && chosen ? { ...stored, providerName: chosen.name } : null,
      status: current
        ? {
            available: true,
            message: current.model
              ? `The assistant uses ${current.providerName} / ${current.model}.`
              : "The assistant runs the built-in demo script.",
          }
        : { available: false, message: `The assistant is off. ${this.assistant.offReason() ?? ""}`.trim() },
      suggestions: { anthropicModels: [...ANTHROPIC_MODEL_SUGGESTIONS] },
    };
  }

  // --- Providers ---------------------------------------------------------------------

  private async existing(id: string): Promise<StoredProvider> {
    const found = await this.repo.findProvider(id);
    if (!found) throw new AiSettingsError("not_found", "That provider does not exist (any more).");
    return found;
  }

  private static kindOf(value: unknown): ProviderKind {
    if (typeof value !== "string" || !(PROVIDER_KINDS as readonly string[]).includes(value)) {
      throw new AiSettingsError("invalid_input", `The kind is one of: ${PROVIDER_KINDS.join(", ")}.`);
    }
    return value as ProviderKind;
  }

  /** A typed key, checked; never echoed in the message. */
  private static checkKey(key: string): string {
    const trimmed = key.trim();
    if (!trimmed || trimmed.length > MAX_KEY || /\s/.test(trimmed)) {
      throw new AiSettingsError("invalid_input", "The key should be pasted as the provider gives it, without spaces.");
    }
    return trimmed;
  }

  /** The address as it will be stored (null for none), checked. */
  private static checkBaseUrl(kind: ProviderKind, baseUrl: string | null | undefined, withKey: boolean): string | null {
    const value = baseUrl?.trim() || null;
    if (kind === "openai-compatible" && !value) {
      throw new AiSettingsError(
        "invalid_input",
        "An OpenAI-compatible provider needs its address, for example https://api.openai.com/v1 or http://localhost:11434/v1.",
      );
    }
    if (!value) return null;
    const check = checkAddress(value, withKey);
    if (!check.ok) throw new AiSettingsError("invalid_input", check.error);
    return check.address;
  }

  /** The checked fields of a provider as it would be after `input`. */
  private async checked(input: ProviderInput, current: StoredProvider | null) {
    const kind = AiSettingsService.kindOf(input.kind ?? current?.kind);
    if (current && input.kind !== undefined && input.kind !== current.kind) {
      throw new AiSettingsError("invalid_input", "A provider's kind cannot change; add a new provider instead.");
    }
    const name = (input.name ?? current?.name ?? "").trim();
    if (!name || name.length > MAX_NAME) throw new AiSettingsError("invalid_input", `The name has 1 to ${MAX_NAME} characters.`);
    const others = await this.repo.listProviders();
    if (others.some((p) => p.name.toLowerCase() === name.toLowerCase() && p.id !== current?.id)) {
      throw new AiSettingsError("conflict", `There is already a provider named "${name}".`);
    }
    const key = typeof input.apiKey === "string" ? AiSettingsService.checkKey(input.apiKey) : input.apiKey;
    const keyWillBeSet = key === undefined ? !!current?.hasKey : key !== null;
    if (kind === "anthropic" && !keyWillBeSet) throw new AiSettingsError("invalid_input", "An Anthropic provider needs its API key.");
    const baseUrl = AiSettingsService.checkBaseUrl(kind, input.baseUrl === undefined ? current?.baseUrl : input.baseUrl, keyWillBeSet);
    return { kind, name, baseUrl, key };
  }

  async addProvider(input: ProviderInput): Promise<ProviderView> {
    const { kind, name, baseUrl, key } = await this.checked(input, null);
    // The id comes first: the key is sealed bound to it, and the row and its
    // key are written in one insert, so a refused save leaves nothing behind.
    const id = randomUUID();
    const created = await this.repo.createProvider({ id, name, kind, baseUrl, apiKey: key ? this.seal(id, key) : null });
    await this.assistant.reload();
    return this.toView(created);
  }

  async updateProvider(id: string, input: ProviderInput): Promise<ProviderView> {
    const current = await this.existing(id);
    const { name, baseUrl, key } = await this.checked(input, current);
    const updated = await this.repo.updateProvider(id, {
      name,
      baseUrl,
      ...(key === undefined ? {} : { apiKey: key === null ? null : this.seal(id, key) }),
    });
    await this.assistant.reload();
    return this.toView(updated);
  }

  /** Removes a provider and its key. If the assistant used it, the assistant is off. */
  async removeProvider(id: string): Promise<void> {
    await this.existing(id);
    await this.repo.deleteProvider(id);
    await this.assistant.reload();
  }

  // --- The assistant's choice ----------------------------------------------------------

  async setAssistant(input: AssistantInput): Promise<AiSettingsView> {
    if (input.providerId === null) {
      await this.repo.setAssistant(null);
      await this.assistant.reload();
      return this.view();
    }
    const provider = await this.repo.findProvider(input.providerId);
    if (!provider) throw new AiSettingsError("invalid_input", "That provider does not exist (any more).");
    const typed = input.model?.trim() ?? "";
    const model = typed || (provider.kind === "anthropic" ? DEFAULT_ANTHROPIC_MODEL : "");
    if (!model) throw new AiSettingsError("invalid_input", `Type the model name as ${provider.name} knows it.`);
    if (model.length > MAX_MODEL || /\s/.test(model)) {
      throw new AiSettingsError("invalid_input", `A model name has at most ${MAX_MODEL} characters and no spaces.`);
    }
    const maxTokens = input.maxTokens ?? null;
    if (maxTokens !== null && (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > MAX_TOKENS)) {
      throw new AiSettingsError("invalid_input", "The token cap is a whole number of at least 1, or empty for the provider's default.");
    }
    await this.repo.setAssistant({ providerId: provider.id, model, maxTokens });
    await this.assistant.reload();
    return this.view();
  }

  // --- Talking to a provider -------------------------------------------------------------

  /** The provider a probe runs against: saved values, with what is being typed on top. */
  private async probeTarget(input: ProbeInput): Promise<{ kind: ProviderKind; baseUrl: string | null; key: string | undefined; model: string | null }> {
    const saved = input.providerId ? await this.existing(input.providerId) : null;
    const kind = AiSettingsService.kindOf(input.kind ?? saved?.kind);
    if (saved && input.kind !== undefined && input.kind !== saved.kind) {
      throw new AiSettingsError("invalid_input", "A provider's kind cannot change; add a new provider instead.");
    }
    let key: string | undefined;
    if (typeof input.apiKey === "string") key = AiSettingsService.checkKey(input.apiKey);
    else if (input.apiKey === undefined && saved) {
      const opened = await this.openKey(saved);
      if (opened && !opened.ok) throw new AiSettingsError("conflict", UNREADABLE_KEY[opened.why]);
      key = opened?.ok ? opened.value : undefined;
    }
    const baseUrl = AiSettingsService.checkBaseUrl(kind, input.baseUrl === undefined ? saved?.baseUrl : input.baseUrl, !!key);
    let model = input.model?.trim() || null;
    if (!model && saved) {
      const chosen = await this.repo.getAssistant();
      if (chosen?.providerId === saved.id) model = chosen.model;
    }
    if (!model && kind === "anthropic") model = DEFAULT_ANTHROPIC_MODEL;
    return { kind, baseUrl, key, model };
  }

  /**
   * One tiny real call with the saved (or just-typed) settings: a one-word
   * answer from the model, through the same client the chat uses; without a
   * model (an OpenAI-compatible provider not chosen yet), its model list.
   * Sends no trip data. Answers ok or one plain sentence, never the key.
   */
  async test(input: ProbeInput): Promise<ProbeResult> {
    const target = await this.probeTarget(input);
    if (target.kind === "anthropic" && !target.key) return { ok: false, message: "An Anthropic provider needs its API key." };
    if (!target.model) {
      const listed = await this.fetchModels(target.baseUrl!, target.key);
      return listed.ok
        ? { ok: true, message: `The provider answered and lists ${listed.models.length} model${listed.models.length === 1 ? "" : "s"}.` }
        : { ok: false, message: listed.message };
    }
    const provider = buildProvider({ ...target, model: target.model, maxRetries: 0, fetch: this.fetchImpl });
    const signal = AbortSignal.timeout(TEST_TIMEOUT_MS);
    try {
      let ended = false;
      for await (const event of provider.assistantTurn({
        system: TEST_SYSTEM,
        messages: [{ role: "user", content: "OK?" }],
        tools: [],
        // Enough for a short thought and one word; the test checks the connection, not the answer.
        ...(target.kind === "anthropic" ? { maxTokens: 256 } : {}),
        signal,
      }) as AsyncIterable<AssistantTurnEvent>) {
        if (event.type === "turn-end") ended = true;
      }
      if (!ended) return { ok: false, message: "The provider's answer ended early." };
      return { ok: true, message: `The provider answered with ${target.model}.` };
    } catch (err) {
      return { ok: false, message: this.failure(err, target, signal.aborted) };
    }
  }

  /** A failed call as one plain sentence, with the key taken out. */
  private failure(err: unknown, target: { baseUrl: string | null; key: string | undefined; model: string | null; kind: ProviderKind }, timedOut: boolean): string {
    if (timedOut) return `The provider did not answer within ${TEST_TIMEOUT_MS / 1000} seconds.`;
    const safe = safeError(err, target.key);
    const status = statusOf(err) ?? safe.status;
    const host = hostOf(target.baseUrl ?? "https://api.anthropic.com");
    if (status === 401 || status === 403) {
      return target.key ? `The provider refused the key (HTTP ${status}).` : `The provider asks for a key (HTTP ${status}).`;
    }
    if (status === 404) {
      return `The provider does not know the model "${target.model}", or the address is wrong (HTTP 404).`;
    }
    if (status === 429) return "The provider is busy or the account is over its limit (HTTP 429). Try again later.";
    if (status !== undefined) return `The provider answered with an error (HTTP ${status}): ${safe.message}`;
    if (/redirect/i.test(safe.message)) {
      return "The provider answered with a redirect; it is refused so the key does not go to another address.";
    }
    return `Could not reach ${host}: ${safe.message}`;
  }

  /** GET <baseUrl>/models on an OpenAI-compatible endpoint, made safe to show. */
  private async fetchModels(baseUrl: string, key: string | undefined): Promise<{ ok: true; models: string[] } | { ok: false; message: string }> {
    try {
      const res = await this.fetchImpl(`${baseUrl}/models`, {
        headers: key ? { Authorization: `Bearer ${key}` } : {},
        signal: AbortSignal.timeout(MODELS_TIMEOUT_MS),
      });
      const text = await res.text();
      if (res.status === 401 || res.status === 403) {
        return { ok: false, message: key ? `The provider refused the key (HTTP ${res.status}).` : `The provider asks for a key (HTTP ${res.status}).` };
      }
      if (!res.ok) return { ok: false, message: `The provider did not list its models (HTTP ${res.status}); type the model name instead.` };
      let body: { data?: { id?: unknown }[]; models?: { name?: unknown; model?: unknown }[] };
      try {
        body = JSON.parse(text) as typeof body;
      } catch {
        return { ok: false, message: "The provider's model list is not JSON; type the model name instead." };
      }
      const ids = [
        ...(body.data ?? []).map((m) => m.id),
        // Ollama's own /api/tags shape, in case the address points there.
        ...(body.models ?? []).map((m) => m.name ?? m.model),
      ].filter((m): m is string => typeof m === "string" && m.length > 0);
      return { ok: true, models: [...new Set(ids)].sort() };
    } catch (err) {
      const e = err as Error & { cause?: { message?: string } };
      if (e.name === "TimeoutError") return { ok: false, message: `The provider did not answer within ${MODELS_TIMEOUT_MS / 1000} seconds.` };
      const why = redact(e.cause?.message ?? e.message ?? "unknown error", key);
      if (/redirect/i.test(why)) {
        return { ok: false, message: "The provider answered with a redirect; it is refused so the key does not go to another address." };
      }
      return { ok: false, message: `Could not reach ${hostOf(baseUrl)}: ${why}` };
    }
  }

  /**
   * The models to offer. An OpenAI-compatible endpoint is asked for its list
   * (GET /models); Anthropic models are typed, with suggestions. Nothing is
   * stored. When the endpoint does not answer, the reason says to type it.
   */
  async listModels(input: ProbeInput): Promise<{ models: string[]; source: "provider" | "suggestions" }> {
    const target = await this.probeTarget(input);
    if (target.kind === "anthropic") return { models: [...ANTHROPIC_MODEL_SUGGESTIONS], source: "suggestions" };
    const listed = await this.fetchModels(target.baseUrl!, target.key);
    if (!listed.ok) throw new AiSettingsError("conflict", listed.message);
    return { models: listed.models, source: "provider" };
  }
}
