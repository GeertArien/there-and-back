// Sign-in mode (decision 51) end to end: the real OIDC flow against a fake
// provider listening on localhost, sessions, CSRF, personal tokens on REST
// and MCP, and the access checks on the live and chat routes. Nothing here
// leaves the machine.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import {
  AccountService,
  createAiSettings,
  createPrismaStore,
  createToolServerSettings,
  createConversations,
  createServices,
  TripEvents,
  type ConversationService,
  type Services,
} from "@there-and-back/core";
import { FakeLegService, FakeOidcProvider, createTestDb, type TestDb } from "@there-and-back/core/testing";
import { buildApp } from "../app.js";
import { describeAuth, loadConfig, ConfigError, type ServerConfig } from "../config.js";
import { SseClient, closeApp, listen } from "../test-sse.js";

const APP_URL = "http://trips.test";
const CLIENT_ID = "there-and-back";
const CLIENT_SECRET = "fake-client-secret";
const SHARED = "the-old-shared-token";
const CSRF = { "x-requested-by": "there-and-back" };

let db: TestDb;
let provider: FakeOidcProvider;
let services: Services;
let now = new Date();
let accounts: AccountService;
let conversations: ConversationService;
const apps: FastifyInstance[] = [];
const clients: SseClient[] = [];

beforeAll(async () => {
  db = await createTestDb();
  provider = new FakeOidcProvider({
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    users: [
      { sub: "u-ann", preferred_username: "ann", name: "Ann", email: "ann@example.com", groups: ["travellers"] },
      { sub: "u-bob", preferred_username: "bob", name: "Bob", groups: ["travellers"] },
      { sub: "u-eve", preferred_username: "eve", name: "Eve", groups: ["strangers"] },
    ],
  });
  await provider.start();
  const store = createPrismaStore(db.prisma);
  services = createServices({ store, legs: new FakeLegService(), geocoder: null, events: new TripEvents() });
  accounts = new AccountService(store, () => now);
  conversations = createConversations(store, services);
}, 60_000);

afterAll(async () => {
  await provider?.close();
  await db?.cleanup();
});

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  await Promise.all(apps.splice(0).map(closeApp));
  now = new Date();
});

function config(extra: Record<string, string> = {}): ServerConfig {
  return {
    ...loadConfig({
      OIDC_ISSUER_URL: provider.issuer,
      OIDC_CLIENT_ID: CLIENT_ID,
      OIDC_CLIENT_SECRET: CLIENT_SECRET,
      APP_URL,
      API_AUTH_TOKEN: SHARED,
      ...extra,
    }),
    isProduction: true,
  };
}

async function start(extra: Record<string, string> = {}) {
  const app = await buildApp({
    config: config(extra),
    services,
    accounts,
    conversations,
    // The demo script, so the chat can run.
    aiSettings: createAiSettings({ prisma: db.prisma, env: { AI_PROVIDER: "scripted" } }),
    toolServers: createToolServerSettings({ prisma: db.prisma, env: {} }),
  });
  apps.push(app);
  await app.ready();
  return app;
}

const setCookies = (res: LightMyRequestResponse | Response): string[] => {
  if ("getSetCookie" in res.headers) return (res.headers as Headers).getSetCookie();
  const v = (res as LightMyRequestResponse).headers["set-cookie"];
  return v === undefined ? [] : Array.isArray(v) ? v : [String(v)];
};
const cookieValue = (res: LightMyRequestResponse, name: string) =>
  setCookies(res)
    .map((c) => c.split(";")[0]!)
    .find((c) => c.startsWith(`${name}=`))
    ?.slice(name.length + 1);

/** The whole sign-in: login, the provider, the callback. Returns the callback's answer and the session cookie. */
async function signIn(app: FastifyInstance, username: string, opts: { returnTo?: string; tamperState?: boolean } = {}) {
  provider.autoUser = username;
  const login = await app.inject({ method: "GET", url: `/api/auth/login?returnTo=${encodeURIComponent(opts.returnTo ?? "/trips")}` });
  expect(login.statusCode).toBe(302);
  const authorize = new URL(login.headers.location as string);
  expect(authorize.origin).toBe(provider.issuer);
  expect(authorize.searchParams.get("redirect_uri")).toBe(`${APP_URL}/api/auth/callback`);
  expect(authorize.searchParams.get("scope")).toBe("openid profile email groups");
  expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
  expect(authorize.searchParams.get("nonce")).toBeTruthy();
  const state = cookieValue(login, "tab_oidc_state")!;
  expect(state).toBe(authorize.searchParams.get("state"));

  const fromProvider = await fetch(authorize, { redirect: "manual" });
  expect(fromProvider.status).toBe(302);
  const back = new URL(fromProvider.headers.get("location")!);
  expect(back.origin + back.pathname).toBe(`${APP_URL}/api/auth/callback`);

  const callback = await app.inject({
    method: "GET",
    url: back.pathname + back.search,
    headers: { cookie: `tab_oidc_state=${opts.tamperState ? "someone-elses" : state}` },
  });
  return { callback, session: cookieValue(callback, "tab_session") };
}

async function session(app: FastifyInstance, username: string) {
  const { callback, session } = await signIn(app, username);
  expect(callback.statusCode, callback.body).toBe(302);
  return { cookie: `tab_session=${session}` };
}

describe("configuration", () => {
  it("needs the client and APP_URL with an issuer, and says which mode it is in", () => {
    expect(() => loadConfig({ OIDC_ISSUER_URL: "https://auth.example.com" })).toThrow(ConfigError);
    expect(() => loadConfig({ OIDC_ISSUER_URL: "https://auth.example.com", OIDC_CLIENT_ID: "x", OIDC_CLIENT_SECRET: "y" })).toThrow(/APP_URL/);
    const c = loadConfig({
      OIDC_ISSUER_URL: "https://auth.example.com",
      OIDC_CLIENT_ID: "x",
      OIDC_CLIENT_SECRET: "y",
      APP_URL: "https://trips.example.com/",
      OIDC_ADMIN_GROUP: "trip-admins",
      API_AUTH_TOKEN: "old",
    });
    expect(c.oidc).toMatchObject({ appUrl: "https://trips.example.com", adminGroup: "trip-admins" });
    expect(describeAuth(c)).toBe(
      "auth: oidc (auth.example.com; admin group trip-admins); API_AUTH_TOKEN is set but not accepted in this mode",
    );
    expect(describeAuth(loadConfig({ API_AUTH_TOKEN: "t" }))).toBe("auth: shared token");
    expect(describeAuth(loadConfig({}))).toBe("auth: open (API_AUTH_TOKEN is not set)");
  });
});

describe("signing in", () => {
  it("walks the authorization code flow with PKCE, makes a session cookie and adopts ownerless trips", async () => {
    const old = await services.trips.create({ kind: "person", label: "Before users" }, { title: "From before users" });
    const app = await start();
    expect((await app.inject({ method: "GET", url: "/api/auth/me" })).json()).toEqual({ mode: "oidc", user: null });

    const { callback, session } = await signIn(app, "ann", { returnTo: "/trips/abc/route/brief" });
    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe("/trips/abc/route/brief");
    const sessionCookie = setCookies(callback).find((c) => c.startsWith("tab_session="))!;
    expect(sessionCookie).toMatch(/HttpOnly/);
    expect(sessionCookie).toMatch(/SameSite=Lax/);
    expect(sessionCookie).toMatch(/Max-Age=2592000/);
    expect(sessionCookie).not.toMatch(/Secure/); // APP_URL is http here
    // The client authenticated at the token endpoint with its secret.
    expect(provider.tokenRequests.at(-1)!.authorization).toMatch(/^Basic /);

    const me = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: `tab_session=${session}` } })).json();
    // Name and groups came from userinfo: the ID token has neither.
    expect(me).toEqual({
      mode: "oidc",
      user: { id: expect.any(String), username: "ann", displayName: "Ann", email: "ann@example.com", isAdmin: true },
    });
    const trips = (await app.inject({ method: "GET", url: "/api/trips", headers: { cookie: `tab_session=${session}` } })).json();
    expect(trips.trips.find((x: { id: string }) => x.id === old.trip.id)).toMatchObject({ role: "owner" });
  });

  it("sets Secure cookies when APP_URL is https", async () => {
    const app = await start({ APP_URL: "https://trips.test" });
    const login = await app.inject({ method: "GET", url: "/api/auth/login" });
    expect(setCookies(login)[0]).toMatch(/; Secure/);
  });

  it("refuses a callback whose state is not the one this browser started", async () => {
    const app = await start();
    const { callback, session } = await signIn(app, "ann", { tamperState: true });
    expect(callback.statusCode).toBe(400);
    expect(callback.body).toContain("expired or was started in another browser");
    expect(session).toBeUndefined();
  });

  it("refuses an ID token with the wrong nonce", async () => {
    const app = await start();
    provider.nextNonce = "not-the-nonce";
    const { callback, session } = await signIn(app, "ann");
    expect(callback.statusCode).toBe(400);
    expect(callback.body).toContain("Signing in did not work");
    expect(session).toBeUndefined();
  });

  it("lets in only the allowed group, when one is set", async () => {
    const app = await start({ OIDC_ALLOWED_GROUP: "travellers" });
    const eve = await signIn(app, "eve");
    expect(eve.callback.statusCode).toBe(403);
    expect(eve.callback.body).toContain("No access");
    expect(eve.callback.body).toContain("(eve) does not have access");
    expect(eve.session).toBeUndefined();
    expect((await signIn(app, "bob")).callback.statusCode).toBe(302);
  });

  it("refuses the shared token in sign-in mode", async () => {
    const app = await start();
    const res = await app.inject({ method: "GET", url: "/api/trips", headers: { authorization: `Bearer ${SHARED}` } });
    expect(res.statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/trips" })).statusCode).toBe(401);
  });
});

describe("sessions", () => {
  it("expire 30 days after last use, slide while used, and end on logout", async () => {
    const app = await start();
    now = new Date("2030-01-01T00:00:00Z");
    const ann = await session(app, "ann");
    now = new Date("2030-01-25T00:00:00Z");
    expect((await app.inject({ method: "GET", url: "/api/trips", headers: ann })).statusCode).toBe(200);
    now = new Date("2030-02-20T00:00:00Z"); // 26 days after the last use: still on
    expect((await app.inject({ method: "GET", url: "/api/trips", headers: ann })).statusCode).toBe(200);
    now = new Date("2030-03-23T00:00:00Z"); // 31 days later: gone
    expect((await app.inject({ method: "GET", url: "/api/trips", headers: ann })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: ann })).json().user).toBeNull();

    const fresh = await session(app, "ann");
    expect((await app.inject({ method: "POST", url: "/api/auth/logout", headers: fresh })).statusCode).toBe(403);
    const out = await app.inject({ method: "POST", url: "/api/auth/logout", headers: { ...fresh, ...CSRF } });
    expect(out.statusCode).toBe(204);
    expect(setCookies(out)[0]).toMatch(/^tab_session=; .*Max-Age=0/);
    expect((await app.inject({ method: "GET", url: "/api/trips", headers: fresh })).statusCode).toBe(401);
  });

  it("refuses a change made with the cookie but without the CSRF header", async () => {
    const app = await start();
    const ann = await session(app, "ann");
    const body = { "content-type": "application/json" };
    const refused = await app.inject({ method: "POST", url: "/api/trips", headers: { ...ann, ...body }, payload: { title: "Forged" } });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error.message).toMatch(/x-requested-by/);
    const made = await app.inject({ method: "POST", url: "/api/trips", headers: { ...ann, ...body, ...CSRF }, payload: { title: "Mine" } });
    expect(made.statusCode).toBe(200);
    // The change log names the user, not the X-Actor header.
    const tripId = made.json().trip.id;
    const changes = (await app.inject({ method: "GET", url: `/api/trips/${tripId}/changes`, headers: { ...ann, "x-actor": "Mallory" } })).json();
    expect(changes.changes[0].actor).toMatchObject({ kind: "person", label: "Ann" });
  });
});

describe("admins", () => {
  it("lets only the admin group change the AI settings; everyone can read them", async () => {
    provider.users.find((u) => u.preferred_username === "bob")!.groups = ["travellers", "trip-admins"];
    try {
      const app = await start({ OIDC_ADMIN_GROUP: "trip-admins" });
      const ann = await session(app, "ann");
      const bob = await session(app, "bob");
      expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: ann })).json().user.isAdmin).toBe(false);
      expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: bob })).json().user.isAdmin).toBe(true);
      const put = (headers: Record<string, string>) =>
        app.inject({
          method: "PUT",
          url: "/api/ai-settings/assistant",
          headers: { ...headers, ...CSRF, "content-type": "application/json" },
          payload: { providerId: null },
        });
      expect((await app.inject({ method: "GET", url: "/api/ai-settings", headers: ann })).statusCode).toBe(200);
      expect((await put(ann)).statusCode).toBe(403);
      expect((await put(bob)).statusCode).toBe(200);
      // Admin gives no way into someone else's trip.
      const annTrip = (
        await app.inject({ method: "POST", url: "/api/trips", headers: { ...ann, ...CSRF, "content-type": "application/json" }, payload: { title: "Ann's" } })
      ).json().trip.id;
      expect((await app.inject({ method: "GET", url: `/api/trips/${annTrip}`, headers: bob })).statusCode).toBe(404);
    } finally {
      provider.users.find((u) => u.preferred_username === "bob")!.groups = ["travellers"];
    }
  });

  it("lets only the admin group add, change, remove or test tool servers; everyone can read them; tokens count as their user", async () => {
    provider.users.find((u) => u.preferred_username === "bob")!.groups = ["travellers", "trip-admins"];
    try {
      const app = await start({ OIDC_ADMIN_GROUP: "trip-admins" });
      const json = { "content-type": "application/json" };
      const ann = await session(app, "ann");
      const bob = await session(app, "bob");
      const tokenOf = async (who: Record<string, string>) => ({
        authorization: `Bearer ${(await app.inject({ method: "POST", url: "/api/me/tokens", headers: { ...who, ...json, ...CSRF }, payload: { name: "t" } })).json().secret}`,
      });
      const annToken = await tokenOf(ann);
      const bobToken = await tokenOf(bob);
      const send = (method: "POST" | "PATCH" | "DELETE", url: string, headers: Record<string, string>, payload?: unknown) =>
        app.inject({ method, url, headers: { ...headers, ...CSRF, ...(payload ? json : {}) }, ...(payload ? { payload: payload as object } : {}) });
      const body = { name: "Gateway", url: "http://127.0.0.1:9/mcp" };

      for (const who of [ann, annToken]) {
        expect((await app.inject({ method: "GET", url: "/api/tool-servers", headers: who })).statusCode).toBe(200);
        expect((await send("POST", "/api/tool-servers", who, body)).statusCode).toBe(403);
        expect((await send("POST", "/api/tool-servers/test", who, { url: body.url })).statusCode).toBe(403);
      }
      const added = await send("POST", "/api/tool-servers", bob, body);
      expect(added.statusCode).toBe(201);
      const id = added.json().id;
      for (const who of [ann, annToken]) {
        expect((await send("PATCH", `/api/tool-servers/${id}`, who, { enabled: false })).statusCode).toBe(403);
        expect((await send("DELETE", `/api/tool-servers/${id}`, who)).statusCode).toBe(403);
      }
      expect((await send("PATCH", `/api/tool-servers/${id}`, bobToken, { enabled: false })).statusCode).toBe(200);
      expect((await send("DELETE", `/api/tool-servers/${id}`, bobToken)).statusCode).toBe(204);
      expect((await app.inject({ method: "GET", url: "/api/tool-servers", headers: ann })).json().servers).toEqual([]);
    } finally {
      // The tokens test below counts tokens from a clean start.
      await db.prisma.accessToken.deleteMany();
      provider.users.find((u) => u.preferred_username === "bob")!.groups = ["travellers"];
    }
  });
});

describe("personal access tokens", () => {
  it("are made with a session, work on REST and MCP as that user, cannot make tokens, and can be revoked", async () => {
    const app = await start();
    const ann = await session(app, "ann");
    const bob = await session(app, "bob");
    const json = { "content-type": "application/json" };

    // Made with the browser session (and the CSRF header).
    expect((await app.inject({ method: "POST", url: "/api/me/tokens", headers: { ...bob, ...json }, payload: { name: "x" } })).statusCode).toBe(403);
    const made = await app.inject({ method: "POST", url: "/api/me/tokens", headers: { ...bob, ...json, ...CSRF }, payload: { name: "Claude Desktop" } });
    expect(made.statusCode).toBe(201);
    const { token, secret } = made.json();
    expect(secret).toMatch(/^tab_/);
    const listed = (await app.inject({ method: "GET", url: "/api/me/tokens", headers: bob })).json();
    expect(listed.tokens).toEqual([{ id: token.id, name: "Claude Desktop", createdAt: expect.any(String), lastUsedAt: null }]);
    expect(JSON.stringify(listed)).not.toContain(secret);
    expect((await app.inject({ method: "GET", url: "/api/me/tokens", headers: ann })).json().tokens).toEqual([]);

    // REST as Bob: his trips only; a change needs no CSRF header with a token.
    const bearer = { authorization: `Bearer ${secret}` };
    const annTrip = (
      await app.inject({ method: "POST", url: "/api/trips", headers: { ...ann, ...json, ...CSRF }, payload: { title: "Ann only" } })
    ).json().trip.id;
    expect((await app.inject({ method: "GET", url: `/api/trips/${annTrip}`, headers: bearer })).statusCode).toBe(404);
    const bobTrip = await app.inject({ method: "POST", url: "/api/trips", headers: { ...bearer, ...json }, payload: { title: "Bob's" } });
    expect(bobTrip.statusCode).toBe(200);
    expect(bobTrip.json().trip).toMatchObject({ role: "owner", members: [{ username: "bob" }] });

    // A token cannot make or list tokens.
    expect((await app.inject({ method: "POST", url: "/api/me/tokens", headers: { ...bearer, ...json }, payload: { name: "more" } })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/api/me/tokens", headers: bearer })).statusCode).toBe(403);

    // MCP as Bob, with the token; the browser session does not open MCP.
    const mcpHeaders = { ...json, accept: "application/json, text/event-stream" };
    const initialize = {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "Claude Desktop", version: "0" } },
    };
    expect((await app.inject({ method: "POST", url: "/api/mcp", headers: { ...mcpHeaders, ...bob, ...CSRF }, payload: initialize })).statusCode).toBe(401);
    const init = await app.inject({ method: "POST", url: "/api/mcp", headers: { ...mcpHeaders, ...bearer }, payload: initialize });
    expect(init.statusCode).toBe(200);
    const sid = init.headers["mcp-session-id"] as string;
    const rpc = (id: number, name: string, args: unknown, headers: Record<string, string> = bearer) =>
      app.inject({
        method: "POST",
        url: "/api/mcp",
        headers: { ...mcpHeaders, ...headers, "mcp-session-id": sid, "mcp-protocol-version": "2025-06-18" },
        payload: { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } },
      });
    const listedOverMcp = JSON.parse((await rpc(2, "list_trips", {})).json().result.content[0].text);
    expect(listedOverMcp.trips.map((x: { title: string }) => x.title)).toEqual(["Bob's"]);
    const refused = (await rpc(3, "get_trip", { tripId: annTrip })).json().result;
    expect(refused.isError).toBe(true);
    expect(JSON.parse(refused.content[0].text).error.code).toBe("not_found");
    const created = JSON.parse((await rpc(4, "update_brief", { tripId: bobTrip.json().trip.id, brief: "Over MCP" })).json().result.content[0].text);
    expect(created.changeId).toBeTruthy();
    const changes = (await app.inject({ method: "GET", url: `/api/trips/${bobTrip.json().trip.id}/changes`, headers: bob })).json().changes;
    expect(changes[0].actor).toMatchObject({ kind: "ai", label: "Claude Desktop" });
    // Ann's token cannot use Bob's MCP session.
    const annSecret = (
      await app.inject({ method: "POST", url: "/api/me/tokens", headers: { ...ann, ...json, ...CSRF }, payload: { name: "Ann's" } })
    ).json().secret;
    expect((await rpc(5, "list_trips", {}, { authorization: `Bearer ${annSecret}` })).statusCode).toBe(404);

    // Revoked: refused at once, on REST and MCP.
    expect((await app.inject({ method: "DELETE", url: `/api/me/tokens/${token.id}`, headers: ann })).statusCode).toBe(403);
    expect((await app.inject({ method: "DELETE", url: `/api/me/tokens/${token.id}`, headers: { ...ann, ...CSRF } })).statusCode).toBe(404);
    expect((await app.inject({ method: "DELETE", url: `/api/me/tokens/${token.id}`, headers: { ...bob, ...CSRF } })).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: "/api/trips", headers: bearer })).statusCode).toBe(401);
    expect((await rpc(6, "list_trips", {})).statusCode).toBe(401);
  });
});

describe("live events and the chat follow membership", () => {
  it("refuses a non-member, ends a stream when access is lost, and tells the user their own access changes", async () => {
    const app = await start();
    const base = await listen(app);
    const ann = await session(app, "ann");
    const bob = await session(app, "bob");
    const json = { "content-type": "application/json", ...CSRF };
    const tripId = (await app.inject({ method: "POST", url: "/api/trips", headers: { ...ann, ...json }, payload: { title: "Live" } })).json().trip.id;

    const open = async (url: string, headers: Record<string, string>) => {
      const client = await SseClient.open(`${base}${url}`, { headers });
      clients.push(client);
      return client;
    };
    expect((await open(`/api/events?tripId=${tripId}`, bob)).response.status).toBe(404);
    const chatRefused = await fetch(`${base}/api/trips/${tripId}/chat`, { method: "POST", headers: { ...bob, ...json }, body: JSON.stringify({ message: "Hi" }) });
    expect(chatRefused.status).toBe(404);

    const mine = await open("/api/events", bob);
    await mine.until("hello");
    await app.inject({ method: "POST", url: `/api/trips/${tripId}/members`, headers: { ...ann, ...json }, payload: { username: "bob" } });
    expect((await mine.until("access")).data).toMatchObject({ tripId, change: "granted" });

    const stream = await open(`/api/events?tripId=${tripId}`, bob);
    expect(stream.response.status).toBe(200);
    await stream.until("hello");
    await app.inject({ method: "PATCH", url: `/api/trips/${tripId}`, headers: { ...ann, ...json }, payload: { brief: "Seen by Bob" } });
    expect((await stream.until("change")).data).toMatchObject({ action: "update_brief", actor: { label: "Ann" } });

    // The assistant runs for Bob now, as Bob.
    const chat = await SseClient.open(`${base}/api/trips/${tripId}/chat`, { method: "POST", headers: { ...bob, ...json }, body: JSON.stringify({ message: "Hi" }) });
    clients.push(chat);
    expect(chat.response.status).toBe(200);
    expect((await chat.all()).map((e) => e.event)).toContain("done");

    const bobId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: bob })).json().user.id;
    await app.inject({ method: "DELETE", url: `/api/trips/${tripId}/members/${bobId}`, headers: { ...ann, ...CSRF } });
    expect((await stream.until("access")).data).toEqual({ tripId, change: "revoked" });
    const rest = await stream.all();
    expect(rest.at(-1)!.event).toBe("access");
    expect((await mine.until("access")).data).toMatchObject({ tripId, change: "revoked" });
  });
});

describe("conversations follow membership", () => {
  it("hides every conversation route from a non-member; members share and continue a conversation, each as themselves", async () => {
    const app = await start();
    const base = await listen(app);
    const ann = await session(app, "ann");
    const bob = await session(app, "bob");
    const eve = await session(app, "eve");
    const json = { "content-type": "application/json", ...CSRF };
    const tripId = (await app.inject({ method: "POST", url: "/api/trips", headers: { ...ann, ...json }, payload: { title: "Talks" } })).json().trip.id;
    const userId = async (who: Record<string, string>) => (await app.inject({ method: "GET", url: "/api/auth/me", headers: who })).json().user.id as string;
    const [annId, bobId] = [await userId(ann), await userId(bob)];

    const chat = async (who: Record<string, string>, body: unknown) => {
      const client = await SseClient.open(`${base}/api/trips/${tripId}/chat`, { method: "POST", headers: { ...who, ...json }, body: JSON.stringify(body) });
      clients.push(client);
      return client;
    };
    const first = await chat(ann, { message: "Hello from Ann" });
    expect(first.response.status).toBe(200);
    const conversationId = (await first.until("conversation")).data.conversationId as string;
    await first.all();

    // Every route, for someone who is not a member: as if nothing were there.
    const routes = (id: string) => [
      { method: "GET" as const, url: `/api/trips/${tripId}/conversations` },
      { method: "POST" as const, url: `/api/trips/${tripId}/conversations`, payload: {} },
      { method: "PATCH" as const, url: `/api/conversations/${id}`, payload: { title: "Mine now" } },
      { method: "GET" as const, url: `/api/conversations/${id}/messages` },
      { method: "POST" as const, url: `/api/conversations/${id}/compact` },
      { method: "DELETE" as const, url: `/api/conversations/${id}` },
    ];
    for (const who of [bob, eve]) {
      for (const route of routes(conversationId)) {
        const res = await app.inject({ ...route, headers: { ...who, ...json } });
        expect(res.statusCode, `${route.method} ${route.url}`).toBe(404);
      }
      const sneaky = await fetch(`${base}/api/trips/${tripId}/chat`, { method: "POST", headers: { ...who, ...json }, body: JSON.stringify({ conversationId, message: "Hi" }) });
      expect(sneaky.status).toBe(404);
    }
    // Without the CSRF header, a change is refused before anything else.
    expect((await app.inject({ method: "PATCH", url: `/api/conversations/${conversationId}`, headers: { ...ann, "content-type": "application/json" }, payload: { title: "x" } })).statusCode).toBe(403);
    // The conversation was not touched by any of that.
    const untouched = (await app.inject({ method: "GET", url: `/api/conversations/${conversationId}/messages`, headers: ann })).json();
    expect(untouched.conversation.title).toBe("Hello from Ann");
    expect(untouched.messages).toHaveLength(2);

    // Bob joins: he sees the conversation, and Ann's stream hears him continue it.
    await app.inject({ method: "POST", url: `/api/trips/${tripId}/members`, headers: { ...ann, ...json }, payload: { username: "bob" } });
    const listed = (await app.inject({ method: "GET", url: `/api/trips/${tripId}/conversations`, headers: bob })).json().conversations;
    expect(listed.map((c: { id: string }) => c.id)).toEqual([conversationId]);
    expect(listed[0].createdBy).toEqual({ kind: "person", label: "Ann", userId: annId });

    const annLive = await SseClient.open(`${base}/api/events?tripId=${tripId}`, { headers: ann });
    clients.push(annLive);
    await annLive.until("hello");
    const second = await chat(bob, { conversationId, message: "Hello from Bob" });
    expect(second.response.status).toBe(200);
    const bobEvents = await second.all();
    expect(bobEvents[0]!.data).toEqual({ conversationId, created: false });
    const heard = [];
    for (;;) {
      const e = await annLive.until("conversation");
      heard.push([e.data.kind, e.data.by.label, e.data.by.userId ?? null]);
      if (e.data.kind === "idle") break;
    }
    expect(heard).toEqual([
      ["busy", "Bob", bobId],
      ["message", "Bob", bobId],
      ["message", "Assistant", bobId],
      ["idle", "Bob", bobId],
    ]);
    // Only the changes the assistant made (if any) are change notices; the chat itself is not.
    const changes = bobEvents.filter((e) => e.event === "change").length;
    expect(annLive.events.filter((e) => e.event === "change")).toHaveLength(changes);

    const page = (await app.inject({ method: "GET", url: `/api/conversations/${conversationId}/messages`, headers: bob })).json();
    expect(page.messages.filter((m: { role: string }) => m.role === "user").map((m: { author: unknown }) => m.author)).toEqual([
      { kind: "person", label: "Ann", userId: annId },
      { kind: "person", label: "Bob", userId: bobId },
    ]);
    expect((await app.inject({ method: "PATCH", url: `/api/conversations/${conversationId}`, headers: { ...bob, ...json }, payload: { title: "Ours" } })).json().title).toBe("Ours");

    // Removed again: gone for Bob.
    await app.inject({ method: "DELETE", url: `/api/trips/${tripId}/members/${bobId}`, headers: { ...ann, ...CSRF } });
    expect((await app.inject({ method: "GET", url: `/api/conversations/${conversationId}/messages`, headers: bob })).statusCode).toBe(404);
    expect((await app.inject({ method: "DELETE", url: `/api/conversations/${conversationId}`, headers: { ...ann, ...CSRF } })).statusCode).toBe(204);
  });
});

describe("single-user mode", () => {
  it("is unchanged: the shared token, X-Actor, every trip; no sign-in routes", async () => {
    const app = await buildApp({ config: { ...loadConfig({ API_AUTH_TOKEN: SHARED }), isProduction: true }, services });
    apps.push(app);
    const auth = { authorization: `Bearer ${SHARED}` };
    expect((await app.inject({ method: "GET", url: "/api/auth/me" })).json()).toEqual({ mode: "single-user", user: null });
    expect((await app.inject({ method: "GET", url: "/api/auth/login" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/me/tokens", headers: auth })).statusCode).toBe(404);
    const made = await app.inject({
      method: "POST",
      url: "/api/trips",
      headers: { ...auth, "content-type": "application/json", "x-actor": "Anna" },
      payload: { title: "Shared by all" },
    });
    expect(made.json().trip).toMatchObject({ role: null });
    const all = (await app.inject({ method: "GET", url: "/api/trips", headers: auth })).json().trips;
    // Including the trips the signed-in users made above.
    expect(all.length).toBeGreaterThan(3);
    const changes = (await app.inject({ method: "GET", url: `/api/trips/${made.json().trip.id}/changes`, headers: auth })).json();
    expect(changes.changes[0].actor).toEqual({ kind: "person", label: "Anna" });
  });
});
