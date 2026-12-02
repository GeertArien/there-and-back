import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QueryClient } from "@tanstack/react-query";
import { ASSISTANT_STATUS_KEY } from "@/assistant/queries";
import type { AiProviderView, AiSettings } from "@/lib/api";
import { createQueryClient } from "@/lib/query-client";
import { settingsStore } from "@/lib/stores/settings";
import { fakeFetch, json } from "@/lib/testing/fake-fetch";
import {
  AI_SETTINGS_KEY,
  addressOf,
  aiSettingsQuery,
  keyLine,
  providerInput,
  removeProviderMutation,
  saveProviderMutation,
  setAssistantMutation,
  type ProviderForm,
} from "./ai-settings";
import { observe, run, settled } from "./test-client";

const provider = (over: Partial<AiProviderView> = {}): AiProviderView => ({
  id: "p1",
  name: "Gateway",
  kind: "openai-compatible",
  baseUrl: "https://gateway.test/v1",
  hasKey: true,
  keyProblem: null,
  warning: null,
  createdAt: "2026-12-02T10:00:00.000Z",
  updatedAt: "2026-12-02T10:00:00.000Z",
  ...over,
});

const view = (over: Partial<AiSettings> = {}): AiSettings => ({
  secrets: { state: "ok", canSaveKeys: true, notice: null },
  override: null,
  providers: [provider()],
  assistant: null,
  status: { available: false, message: "The assistant is off." },
  suggestions: { anthropicModels: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"] },
  ...over,
});

const form = (over: Partial<ProviderForm> = {}): ProviderForm => ({
  kind: "openai-compatible",
  name: " Gateway ",
  baseUrl: " https://gateway.test/v1 ",
  apiKey: "",
  removeKey: false,
  ...over,
});

let client: QueryClient;
beforeEach(() => {
  client = createQueryClient();
  settingsStore.save({ name: "Ann", token: "tok" });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("providerInput: the key is write-only", () => {
  it("leaves the key out when none is typed, which keeps the saved one", () => {
    expect(providerInput(form(), provider())).toEqual({ name: "Gateway", baseUrl: "https://gateway.test/v1" });
  });

  it("sends a typed key, trimmed, and the kind only for a new provider", () => {
    expect(providerInput(form({ apiKey: " sk-new " }), null)).toEqual({
      name: "Gateway",
      kind: "openai-compatible",
      baseUrl: "https://gateway.test/v1",
      apiKey: "sk-new",
    });
  });

  it("sends null for Remove key, unless a new key was typed after all", () => {
    expect(providerInput(form({ removeKey: true }), provider()).apiKey).toBeNull();
    expect(providerInput(form({ removeKey: true, apiKey: "sk-x" }), provider()).apiKey).toBe("sk-x");
  });

  it("sends no address for Anthropic", () => {
    expect(providerInput(form({ kind: "anthropic", apiKey: "sk-ant" }), null)).toEqual({ name: "Gateway", kind: "anthropic", apiKey: "sk-ant" });
  });
});

describe("the list's words", () => {
  it("says key saved, no key, or why the saved key is not used", () => {
    expect(keyLine(provider())).toBe("Key saved");
    expect(keyLine(provider({ hasKey: false }))).toBe("No key");
    expect(keyLine(provider({ keyProblem: "The saved key was encrypted with another SECRETS_KEY and cannot be used: type it again." }))).toMatch(
      /another SECRETS_KEY/,
    );
    expect(addressOf(provider())).toBe("gateway.test/v1");
    expect(addressOf(provider({ kind: "anthropic", baseUrl: null }))).toBe("api.anthropic.com");
  });
});

describe("Settings → AI queries", () => {
  it("loads the settings with the token", async () => {
    const { sent } = fakeFetch(() => json(200, view()));
    const { observer, unsubscribe } = observe(client, aiSettingsQuery);
    const result = await settled(observer);
    expect(result.data?.providers[0]?.hasKey).toBe(true);
    expect(sent[0]).toMatchObject({ method: "GET", url: "/api/ai-settings", headers: { authorization: "Bearer tok" } });
    unsubscribe();
  });

  it("after saving a provider or choosing one, reloads the settings and the assistant's status", async () => {
    const { sent } = fakeFetch((req) => {
      if (req.url === "/api/ai-settings/providers" && req.method === "POST") return json(201, provider());
      if (req.url === "/api/ai-settings/assistant") return json(200, view({ status: { available: true, message: "uses" } }));
      if (req.url === "/api/assistant") return json(200, { available: true, provider: "openai-compatible", search: false, flows: [] });
      return json(200, view());
    });
    client.setQueryData(ASSISTANT_STATUS_KEY, { available: false, provider: null, search: false, flows: [] });
    const status = observe(client, { queryKey: ASSISTANT_STATUS_KEY, queryFn: () => fetch("/api/assistant").then((r) => r.json()), staleTime: Infinity });

    await run(client, saveProviderMutation, { input: { name: "Gateway", kind: "openai-compatible", baseUrl: "https://gateway.test/v1", apiKey: "sk-typed" } });
    expect(sent.find((r) => r.method === "POST")?.body).toEqual({ name: "Gateway", kind: "openai-compatible", baseUrl: "https://gateway.test/v1", apiKey: "sk-typed" });
    await settled(status.observer);
    expect(sent.filter((r) => r.url === "/api/assistant")).toHaveLength(1);

    await run(client, setAssistantMutation, { providerId: "p1", model: "llama3.2", maxTokens: null });
    expect(sent.find((r) => r.method === "PUT")).toMatchObject({ url: "/api/ai-settings/assistant", body: { providerId: "p1", model: "llama3.2", maxTokens: null } });
    expect(client.getQueryData<AiSettings>(AI_SETTINGS_KEY)?.status.available).toBe(true);
    const after = await settled(status.observer);
    expect(after.data).toMatchObject({ available: true });
    expect(sent.filter((r) => r.url === "/api/assistant")).toHaveLength(2);
    status.unsubscribe();
  });

  it("removes a provider with DELETE (no body to read) and reloads", async () => {
    const { sent } = fakeFetch((req) => (req.method === "DELETE" ? new Response(null, { status: 204 }) : json(200, view({ providers: [] }))));
    await run(client, removeProviderMutation, provider());
    expect(sent[0]).toMatchObject({ method: "DELETE", url: "/api/ai-settings/providers/p1" });
  });
});
