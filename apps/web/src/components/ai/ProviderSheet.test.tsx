// @vitest-environment happy-dom
// The provider form's write-only key: a saved key is never shown, typing
// replaces it, "Remove key" removes it, and anything else keeps it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import type { AiProviderView } from "@/lib/api";
import { createQueryClient } from "@/lib/query-client";
import { settingsStore } from "@/lib/stores/settings";
import { fakeFetch, json, type SentRequest } from "@/lib/testing/fake-fetch";
import { ProviderFormView } from "./ProviderSheet";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const saved: AiProviderView = {
  id: "p1",
  name: "Gateway",
  kind: "openai-compatible",
  baseUrl: "https://gateway.test/v1",
  hasKey: true,
  keyProblem: null,
  warning: null,
  createdAt: "2026-12-02T10:00:00.000Z",
  updatedAt: "2026-12-02T10:00:00.000Z",
};

let container: HTMLDivElement;
let root: Root;
let sent: SentRequest[];
beforeEach(() => {
  settingsStore.save({ name: "Ann", token: "" });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  sent = fakeFetch((req) => {
    if (req.url === "/api/ai-settings/test") return json(200, { ok: true, message: "The provider answered with llama3.2." });
    return json(200, { ...saved, ...(req.body as object) });
  }).sent;
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function mount(props: Partial<Parameters<typeof ProviderFormView>[0]> = {}) {
  const onDone = vi.fn();
  act(() =>
    root.render(
      <QueryClientProvider client={createQueryClient()}>
        <ProviderFormView provider={saved} canSaveKeys secretsNotice={null} usedByAssistant={false} onDone={onDone} {...props} />
      </QueryClientProvider>,
    ),
  );
  return { onDone };
}

const keyField = () => container.querySelector<HTMLInputElement>('input[type="password"]');
const button = (text: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === text);

function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submit() {
  await act(async () => {
    container.querySelector("form")!.requestSubmit();
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

describe("the provider form", () => {
  it("shows that a key is saved, never the key, and keeps it when none is typed", async () => {
    const { onDone } = mount();
    expect(keyField()!.value).toBe("");
    expect(keyField()!.autocomplete).toBe("new-password");
    expect(container.textContent).toContain("A key is saved. Type a new one to replace it.");
    await submit();
    const patch = sent.find((r) => r.method === "PATCH")!;
    expect(patch.url).toBe("/api/ai-settings/providers/p1");
    expect(patch.body).toEqual({ name: "Gateway", baseUrl: "https://gateway.test/v1" });
    expect(onDone).toHaveBeenCalled();
  });

  it("sends a newly typed key, which replaces the saved one", async () => {
    mount();
    type(keyField()!, "sk-replacement");
    expect(container.textContent).toContain("The new key replaces the saved one when you save.");
    await submit();
    expect(sent.find((r) => r.method === "PATCH")!.body).toMatchObject({ apiKey: "sk-replacement" });
  });

  it("Remove key sends null, and Keep it takes that back", async () => {
    mount();
    act(() => button("Remove key")!.click());
    expect(container.textContent).toContain("The saved key will be removed when you save.");
    act(() => button("Keep it")!.click());
    expect(container.textContent).toContain("A key is saved.");
    act(() => button("Remove key")!.click());
    await submit();
    expect(sent.find((r) => r.method === "PATCH")!.body).toMatchObject({ apiKey: null });
  });

  it("tests what is typed, with the saved key when none is typed, and shows one sentence", async () => {
    mount();
    await act(async () => button("Test")!.click());
    expect(sent.find((r) => r.url === "/api/ai-settings/test")!.body).toEqual({
      providerId: "p1",
      kind: "openai-compatible",
      baseUrl: "https://gateway.test/v1",
    });
    expect(container.querySelector('[role="status"]')!.textContent).toBe("The provider answered with llama3.2.");
  });

  it("without SECRETS_KEY, says so where the key would be typed and has no key field", () => {
    mount({ provider: null, canSaveKeys: false, secretsNotice: "Keys cannot be saved: this server has no SECRETS_KEY." });
    expect(keyField()).toBeNull();
    expect(container.textContent).toContain("Keys cannot be saved: this server has no SECRETS_KEY.");
  });

  it("has no Remove key for Anthropic, which cannot do without one", () => {
    mount({ provider: { ...saved, kind: "anthropic", baseUrl: null } });
    expect(button("Remove key")).toBeUndefined();
    expect(container.querySelector('input[inputmode="url"]')).toBeNull();
  });
});
