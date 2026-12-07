import { afterEach, describe, expect, it, vi } from "vitest";
import { listTrips, signOut } from "@/lib/api";
import { fakeFetch, json } from "@/lib/testing/fake-fetch";
import { AuthStore, authStore, signIn } from "./auth";
import { settingsStore } from "./settings";

afterEach(() => {
  vi.unstubAllGlobals();
  // Back to single-user mode for the other tests.
  (authStore as unknown as { setState(s: object): void }).setState({ mode: "single-user", user: null });
});

const ANN = { id: "u1", username: "ann", displayName: "Ann", email: null, isAdmin: true };

describe("who is using the app (decision 51)", () => {
  it("reads the mode and the user from /api/auth/me", async () => {
    const store = new AuthStore();
    const { sent } = fakeFetch(() => json(200, { mode: "oidc", user: ANN }));
    await store.load();
    expect(sent[0]!.url).toBe("/api/auth/me");
    expect(store.state).toEqual({ mode: "oidc", user: ANN });
  });

  it("falls back to single-user mode when the server cannot say", async () => {
    const store = new AuthStore();
    fakeFetch(() => json(404, {}));
    await store.load();
    expect(store.state).toEqual({ mode: "single-user", user: null });
  });

  it("sends the CSRF header always, and neither token nor X-Actor when signed in", async () => {
    settingsStore.save({ name: "Ann", token: "shared" });
    fakeFetch(() => json(200, { mode: "oidc", user: ANN }));
    await authStore.load();
    const { sent } = fakeFetch(() => json(200, { trips: [] }));
    await listTrips();
    expect(sent[0]!.headers["x-requested-by"]).toBe("there-and-back");
    expect(sent[0]!.headers.authorization).toBeUndefined();
    expect(sent[0]!.headers["x-actor"]).toBeUndefined();
  });

  it("asks again who is signed in after a 401, instead of asking for a token", async () => {
    fakeFetch(() => json(200, { mode: "oidc", user: ANN }));
    await authStore.load();
    const { sent } = fakeFetch((req) => (req.url === "/api/auth/me" ? json(200, { mode: "oidc", user: null }) : json(401, { error: "Unauthorized" })));
    await expect(listTrips()).rejects.toMatchObject({ code: "unauthorized", message: "You are signed out. Sign in again." });
    await vi.waitFor(() => expect(authStore.state.user).toBeNull());
    expect(sent.map((r) => r.url)).toEqual(["/api/trips", "/api/auth/me"]);
    expect(settingsStore.state.needsToken).toBe(false);
  });

  it("signs out with a POST and goes to the server's sign-in with the way back", async () => {
    const { sent } = fakeFetch(() => new Response(null, { status: 204 }));
    await signOut();
    expect(sent[0]).toMatchObject({ method: "POST", url: "/api/auth/logout" });
    const assign = vi.fn();
    signIn({ pathname: "/trips/t1/route/brief", search: "?x=1", assign });
    expect(assign).toHaveBeenCalledWith("/api/auth/login?returnTo=%2Ftrips%2Ft1%2Froute%2Fbrief%3Fx%3D1");
  });
});
