import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  chooseItinerary,
  copyItinerary,
  deleteItinerary,
  getItinerary,
  headerSafe,
  listTrips,
  updateBrief,
} from "./api";
import { settingsStore } from "./stores/settings";
import { fakeFetch, json } from "./testing/fake-fetch";

beforeEach(() => {
  settingsStore.save({ name: "Ann", token: "" });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("api client: what it sends", () => {
  it("sends X-Actor with my name, and no Authorization while there is no token", async () => {
    const { sent } = fakeFetch(() => json(200, { trips: [] }));
    await listTrips();
    expect(sent[0]).toMatchObject({ method: "GET", url: "/api/trips" });
    expect(sent[0]!.headers["x-actor"]).toBe("Ann");
    expect(sent[0]!.headers.authorization).toBeUndefined();
  });

  it("sends the bearer token once it is set", async () => {
    settingsStore.save({ name: "Ann", token: " secret " });
    const { sent } = fakeFetch(() => json(200, { trips: [] }));
    await listTrips();
    expect(sent[0]!.headers.authorization).toBe("Bearer secret");
  });

  it("puts path params in the path, GET options in the query, and POST/PATCH input in a JSON body", async () => {
    const { sent } = fakeFetch(() => json(200, {}));
    await getItinerary("it 1", { includeGeometry: true });
    await updateBrief("t1", { totalNights: 21, origin: { name: "Antwerp", country: "BE" } });
    await chooseItinerary("i1", false);
    await copyItinerary("i1", "Slow (copy)");
    await deleteItinerary("i1");
    expect(sent.map((r) => `${r.method} ${r.url}`)).toEqual([
      "GET /api/itineraries/it%201?includeGeometry=true",
      "PATCH /api/trips/t1",
      "POST /api/itineraries/i1/choose",
      "POST /api/itineraries/i1/copy",
      "DELETE /api/itineraries/i1",
    ]);
    expect(sent[1]!.body).toEqual({ totalNights: 21, origin: { name: "Antwerp", country: "BE" } });
    expect(sent[1]!.headers["content-type"]).toBe("application/json");
    expect(sent[2]!.body).toEqual({ chosen: false });
    expect(sent[3]!.body).toEqual({ name: "Slow (copy)" });
    expect(sent[4]!.body).toBeUndefined();
  });

  it("keeps a name a header can carry: Latin-1 stays, other accents go, the rest is left out", () => {
    expect(headerSafe("Zoë")).toBe("Zoë");
    expect(headerSafe("Čapek")).toBe("Capek");
    expect(headerSafe("Ann 🌍")).toBe("Ann");
    expect(headerSafe("李")).toBe("");
  });
});

describe("api client: errors", () => {
  it("maps the server's error body to an ApiError with its code, message and details", async () => {
    fakeFetch(() =>
      json(400, { error: { code: "invalid_input", message: 'Could not find a place called "Atlantis".', details: { place: "Atlantis" } } }),
    );
    const err = await updateBrief("t1", { origin: { name: "Atlantis" } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 400, code: "invalid_input", details: { place: "Atlantis" } });
    expect((err as ApiError).message).toContain("Atlantis");
  });

  it.each([
    [404, "not_found"],
    [409, "conflict"],
    [503, "unavailable"],
    [500, "internal"],
  ] as const)("a %i without a JSON body is %s", async (status, code) => {
    fakeFetch(() => new Response("oops", { status }));
    await expect(listTrips()).rejects.toMatchObject({ status, code });
  });

  it("a 401 is 'unauthorized' and makes the settings ask for the token", async () => {
    fakeFetch(() => json(401, { error: "Unauthorized" }));
    expect(settingsStore.state.needsToken).toBe(false);
    await expect(listTrips()).rejects.toMatchObject({ status: 401, code: "unauthorized" });
    expect(settingsStore.state.needsToken).toBe(true);
    expect(settingsStore.sheet).toBe("token");
  });

  it("a request that never reaches the server is a 'network' error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    await expect(listTrips()).rejects.toMatchObject({ status: 0, code: "network" });
  });
});
