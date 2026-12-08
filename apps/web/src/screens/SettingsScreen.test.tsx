// @vitest-environment happy-dom
// The Settings page: the name and token are changed in place (a token only
// once the server accepts it), /settings/ai and /settings/tools land on their
// section, tool servers are added with a write-only key, and the back link
// returns to where Settings was opened from.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { apiHeaders, type AiSettings, type ToolServerView, type ToolServers } from "@/lib/api";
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

const TOOL_KEY = "tsk-typed-in-the-browser";
const gatewayServer: ToolServerView = {
  id: "s1",
  name: "Gateway",
  url: "http://gateway.lan:3000/mcp",
  hasKey: true,
  keyProblem: null,
  warning: null,
  enabled: true,
  status: { state: "unreachable", message: "Could not reach the tool server at gateway.lan:3000: connection refused.", tools: [], checkedAt: null },
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
};
let toolServers: ToolServers;

let container: HTMLDivElement;
let root: Root;
let sent: SentRequest[];
let isAdmin: boolean;
let tokens: Array<{ id: string; name: string; createdAt: string; lastUsedAt: string | null }>;
beforeEach(() => {
  isAdmin = true;
  toolServers = { secrets: { state: "ok", canSaveKeys: true, notice: null }, builtIn: null, servers: [] };
  tokens = [{ id: "k1", name: "Laptop", createdAt: "2026-11-30T20:40:00.000Z", lastUsedAt: null }];
  settingsStore.save({ name: "Ann", token: "right" });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  sent = fakeFetch((req) => {
    if (req.url === "/api/ai-settings") return json(200, aiSettings);
    if (req.url === "/api/tool-servers" && req.method === "GET") return json(200, toolServers);
    if (req.url === "/api/tool-servers/test") {
      return json(200, { ok: true, message: "The server answered and offers 2 tools: search_searxng_web_search, search_web_url_read.", tools: [] });
    }
    if (req.url === "/api/tool-servers" && req.method === "POST") {
      const body = req.body as { name: string; url: string; apiKey?: string };
      const created = { ...gatewayServer, id: "s2", name: body.name, url: body.url, hasKey: !!body.apiKey, status: { state: "unknown" as const, message: null, tools: [], checkedAt: null } };
      toolServers = { ...toolServers, servers: [...toolServers.servers, created] };
      return json(201, created);
    }
    if (req.url === "/api/tool-servers/s1" && req.method === "PATCH") {
      toolServers = { ...toolServers, servers: toolServers.servers.map((x) => (x.id === "s1" ? { ...x, ...(req.body as object) } : x)) };
      return json(200, toolServers.servers[0]);
    }
    if (req.url === "/api/auth/me") return json(200, { mode: "oidc", user: { id: "u1", username: "ann", displayName: "Ann Smith", email: null, isAdmin } });
    if (req.url === "/api/me/tokens" && req.method === "GET") return json(200, { tokens });
    if (req.url === "/api/me/tokens" && req.method === "POST") {
      const token = { id: "k2", name: (req.body as { name: string }).name, createdAt: new Date().toISOString(), lastUsedAt: null };
      tokens = [token, ...tokens];
      return json(201, { token, secret: "tab_secret-shown-once" });
    }
    if (req.url === "/api/me/tokens/k1" && req.method === "DELETE") {
      tokens = tokens.filter((t) => t.id !== "k1");
      return new Response(null, { status: 204 });
    }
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
  act(() => root.unmount());
  (authStore as unknown as { setState(s: object): void }).setState({ mode: "single-user", user: null });
  container.remove();
  vi.unstubAllGlobals();
});

async function mount(entry: { pathname: string; state?: unknown }, section?: "ai" | "tools") {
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

const sectionNamed = (title: string) => [...container.querySelectorAll("section")].find((el) => el.querySelector("h2")?.textContent === title)!;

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
  it("has the four sections under one heading, in order", async () => {
    await mount({ pathname: "/settings" });
    expect(container.querySelector("h1")!.textContent).toBe("Settings");
    expect([...container.querySelectorAll("h2")].map((h) => h.textContent)).toEqual(["You", "Access", "AI", "Tool servers"]);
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

  it("opens at the Tool servers section on /settings/tools, its heading focused", async () => {
    await mount({ pathname: "/settings/tools" }, "tools");
    const heading = [...container.querySelectorAll("h2")].find((h) => h.textContent === "Tool servers")!;
    expect(document.activeElement).toBe(heading);
  });

  it("adds a tool server with a key after a Test; the key is sent once and never shown", async () => {
    await mount({ pathname: "/settings" });
    const tools = sectionNamed("Tool servers");
    expect(tools.textContent).toContain("No tool servers yet.");
    const add = [...tools.querySelectorAll("button")].find((b) => b.textContent?.includes("Add a tool server"))!;
    await act(async () => add.click());
    const sheet = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const inSheet = (label: string) => {
      const l = [...sheet.querySelectorAll("label")].find((x) => x.textContent === label)!;
      return sheet.querySelector<HTMLInputElement>(`#${CSS.escape(l.htmlFor)}`)!;
    };
    type(inSheet("Name"), "Gateway");
    type(inSheet("Address"), "http://gateway.lan:3000/mcp");
    expect(inSheet("Key (optional)").type).toBe("password");
    type(inSheet("Key (optional)"), TOOL_KEY);
    const test = [...sheet.querySelectorAll("button")].find((b) => b.textContent === "Test")!;
    await act(async () => test.click());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(sheet.querySelector('[role="status"]')!.textContent).toContain("offers 2 tools");
    expect(sent.find((r) => r.url === "/api/tool-servers/test")!.body).toEqual({ url: "http://gateway.lan:3000/mcp", apiKey: TOOL_KEY });
    await submit(sheet.querySelector("form")!);
    expect(sent.find((r) => r.url === "/api/tool-servers" && r.method === "POST")!.body).toEqual({ name: "Gateway", url: "http://gateway.lan:3000/mcp", apiKey: TOOL_KEY });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    const row = sectionNamed("Tool servers").querySelector('ul[aria-label="Tool servers"]')!;
    expect(row.textContent).toContain("Gateway");
    expect(row.textContent).toContain("Key saved");
    expect(row.textContent).toContain("Not contacted yet.");
    expect(document.body.innerHTML).not.toContain(TOOL_KEY);
  });

  it("shows an unreachable server in a sentence, and turns it off with its switch", async () => {
    toolServers = { ...toolServers, servers: [gatewayServer] };
    await mount({ pathname: "/settings" });
    const tools = sectionNamed("Tool servers");
    expect(tools.textContent).toContain("Unreachable. Could not reach the tool server at gateway.lan:3000: connection refused.");
    const toggle = tools.querySelector<HTMLInputElement>('input[role="switch"]')!;
    expect(toggle.checked).toBe(true);
    await act(async () => toggle.click());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(sent.find((r) => r.url === "/api/tool-servers/s1")).toMatchObject({ method: "PATCH", body: { enabled: false } });
    expect(sectionNamed("Tool servers").textContent).toContain("Off: the assistant does not use it.");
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
    // Access tokens takes the place of Access (decision 52).
    expect([...container.querySelectorAll("h2")].map((h) => h.textContent)).toEqual(["You", "Access tokens", "AI", "Tool servers"]);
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

  it("signed in: lists the tokens, shows a new one once with what a chat client needs, and revokes after asking", async () => {
    await authStore.load();
    await mount({ pathname: "/settings" });
    const list = container.querySelector('ul[aria-label="Your tokens"]')!;
    expect(list.textContent).toContain("Laptop");
    expect(list.textContent).toContain("never used");

    const name = field("Name of a new token");
    const make = saveIn(formOf(name));
    expect(make.disabled).toBe(true);
    type(name, "Phone chat");
    await submit(formOf(name));
    expect(sent.find((r) => r.url === "/api/me/tokens" && r.method === "POST")).toMatchObject({ body: { name: "Phone chat" } });
    const shown = container.querySelector<HTMLInputElement>('input[aria-label="The new token"]')!;
    expect(shown.value).toBe("tab_secret-shown-once");
    expect(container.textContent).toContain("It will not be shown again");
    const hint = container.querySelector('pre[aria-label="For a chat client"]')!.textContent!;
    expect(hint).toContain(`${window.location.origin}/api/mcp`);
    expect(hint).toContain("Authorization: Bearer tab_secret-shown-once");
    expect(container.querySelector('ul[aria-label="Your tokens"]')!.textContent).toContain("Phone chat");

    // Done: the secret is gone from the page for good.
    const done = [...container.querySelectorAll("button")].find((b) => b.textContent === "Done")!;
    act(() => done.click());
    expect(container.textContent).not.toContain("tab_secret-shown-once");

    // Revoke asks first and says what happens.
    const revoke = container.querySelector<HTMLButtonElement>('button[aria-label="Revoke Laptop"]')!;
    act(() => revoke.click());
    const dialog = document.querySelector('[role="alertdialog"]')!;
    expect(dialog.textContent).toContain("stops working at once");
    expect(sent.some((r) => r.method === "DELETE")).toBe(false);
    const confirm = [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Revoke")!;
    await act(async () => confirm.click());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(sent.find((r) => r.method === "DELETE")!.url).toBe("/api/me/tokens/k1");
    expect(container.querySelector('ul[aria-label="Your tokens"]')!.textContent).not.toContain("Laptop");
  });

  it("signed in without being an admin: AI and Tool servers read as sentences, with no form", async () => {
    isAdmin = false;
    toolServers = { ...toolServers, servers: [gatewayServer] };
    await authStore.load();
    await mount({ pathname: "/settings" });
    const ai = sectionNamed("AI");
    expect(ai.textContent).toContain("The assistant is off.");
    expect(ai.textContent).toContain("Only an admin of this app can change these settings.");
    expect(ai.querySelector("form, select, input")).toBeNull();
    expect(ai.textContent).not.toContain("Add a provider");
    const tools = sectionNamed("Tool servers");
    expect(tools.textContent).toContain("The assistant can use tools from: Gateway.");
    expect(tools.textContent).toContain("Only an admin of this app can change these settings.");
    expect(tools.querySelector("form, select, input, button")).toBeNull();
  });

  it("in single-user mode keeps You and Access and has no tokens section", async () => {
    await mount({ pathname: "/settings" });
    expect(container.textContent).not.toContain("Access tokens");
    expect(sent.some((r) => r.url === "/api/me/tokens")).toBe(false);
  });
});
