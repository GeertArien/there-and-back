// @vitest-environment happy-dom
// The Settings page: the name and token are changed in place (a token only
// once the server accepts it), /settings/ai lands on the AI section, and the
// back link returns to where Settings was opened from.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { apiHeaders, type AiSettings } from "@/lib/api";
import { createQueryClient } from "@/lib/query-client";
import { authStore } from "@/lib/stores/auth";
import { settingsStore } from "@/lib/stores/settings";
import { fakeFetch, json, type SentRequest } from "@/lib/testing/fake-fetch";
import { SettingsScreen } from "./SettingsScreen";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const aiSettings: AiSettings = {
  secrets: { state: "ok", canSaveKeys: true, notice: null },
  override: null,
  providers: [],
  assistant: null,
  status: { available: false, message: "The assistant is off. No AI provider is chosen for the assistant." },
  suggestions: { anthropicModels: ["claude-opus-5-5"] },
};

let container: HTMLDivElement;
let root: Root;
let sent: SentRequest[];
beforeEach(() => {
  settingsStore.save({ name: "Ann", token: "right" });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  sent = fakeFetch((req) => {
    if (req.url === "/api/ai-settings") return json(200, aiSettings);
    if (req.url === "/api/auth/me") return json(200, { mode: "oidc", user: { id: "u1", username: "ann", displayName: "Ann Smith", email: null, isAdmin: true } });
    if (req.url === "/api/auth/logout") return new Response(null, { status: 204 });
    if (req.url === "/api/trips") {
      return req.headers.authorization === "Bearer right" || req.headers.authorization === "Bearer new"
        ? json(200, { trips: [] })
        : json(401, { error: "Unauthorized" });
    }
    return json(404, {});
  }).sent;
});
afterEach(() => {
  (authStore as unknown as { setState(s: object): void }).setState({ mode: "single-user", user: null });
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function mount(entry: { pathname: string; state?: unknown }, section?: "ai") {
  await act(async () =>
    root.render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={[entry]}>
          <SettingsScreen section={section} />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

const field = (label: string) => {
  const forLabel = [...container.querySelectorAll("label")].find((l) => l.textContent === label)!;
  return container.querySelector<HTMLInputElement>(`#${CSS.escape(forLabel.htmlFor)}`)!;
};
const formOf = (input: HTMLInputElement) => input.closest("form")!;
const saveIn = (form: HTMLFormElement) => form.querySelector<HTMLButtonElement>('button[type="submit"]')!;

function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submit(form: HTMLFormElement) {
  await act(async () => {
    form.requestSubmit();
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

describe("the Settings page", () => {
  it("has the three sections under one heading, in order", async () => {
    await mount({ pathname: "/settings" });
    expect(container.querySelector("h1")!.textContent).toBe("Settings");
    expect([...container.querySelectorAll("h2")].map((h) => h.textContent)).toEqual(["You", "Access", "AI"]);
    // The AI section has the old screen's content, not a link to it.
    expect(container.textContent).toContain("Add a provider");
  });

  it("changes the name in place; the next request carries it", async () => {
    await mount({ pathname: "/settings" });
    const name = field("Your name");
    expect(name.value).toBe("Ann");
    expect(saveIn(formOf(name)).disabled).toBe(true);
    type(name, " Annabel ");
    expect(saveIn(formOf(name)).disabled).toBe(false);
    await submit(formOf(name));
    expect(settingsStore.state.name).toBe("Annabel");
    expect(apiHeaders()["X-Actor"]).toBe("Annabel");
    expect(saveIn(formOf(name)).disabled).toBe(true);
  });

  it("refuses a token the server refuses, plainly, and keeps the saved one", async () => {
    await mount({ pathname: "/settings" });
    const token = field("Access token");
    expect(token.type).toBe("password");
    type(token, "wrong");
    await submit(formOf(token));
    expect(container.querySelector('[role="alert"]')!.textContent).toBe("The server refused this token. The saved one is still in use.");
    expect(token.getAttribute("aria-invalid")).toBe("true");
    expect(settingsStore.state).toMatchObject({ token: "right", needsToken: false });
    expect(sent.find((r) => r.url === "/api/trips")!.headers.authorization).toBe("Bearer wrong");

    type(token, "right");
    await submit(formOf(token));
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(settingsStore.state.token).toBe("right");

    type(token, "new");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await submit(formOf(token));
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(settingsStore.state.token).toBe("new");
  });

  it("opens at the AI section on /settings/ai, its heading focused", async () => {
    await mount({ pathname: "/settings/ai" }, "ai");
    const heading = [...container.querySelectorAll("h2")].find((h) => h.textContent === "AI")!;
    expect(document.activeElement).toBe(heading);
  });

  it("goes back to where it was opened from, or to the trips", async () => {
    await mount({ pathname: "/settings", state: { from: "/trips/t1/route/options" } });
    expect(container.querySelector('a[aria-label="Back"]')!.getAttribute("href")).toBe("/trips/t1/route/options");
    act(() => root.unmount());
    root = createRoot(container);
    await mount({ pathname: "/settings" });
    expect(container.querySelector('a[aria-label="Back"]')!.getAttribute("href")).toBe("/trips");
  });

  it("signed in (decision 51): shows who, has no name or token fields, and signs out", async () => {
    await authStore.load();
    await mount({ pathname: "/settings" });
    expect([...container.querySelectorAll("h2")].map((h) => h.textContent)).toEqual(["You", "AI"]);
    expect(container.textContent).toContain("Signed in as Ann Smith (ann)");
    expect([...container.querySelectorAll("label")].map((l) => l.textContent)).not.toContain("Access token");
    const out = [...container.querySelectorAll("button")].find((b) => b.textContent === "Sign out")!;
    await act(async () => out.click());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    const logout = sent.find((r) => r.url === "/api/auth/logout")!;
    expect(logout).toMatchObject({ method: "POST" });
    expect(logout.headers["x-requested-by"]).toBe("there-and-back");
    expect(authStore.state.user).toBeNull();
  });
});
