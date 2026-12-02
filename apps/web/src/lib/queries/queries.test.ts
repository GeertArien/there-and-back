import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QueryClient } from "@tanstack/react-query";
import { createQueryClient } from "@/lib/query-client";
import { settingsStore } from "@/lib/stores/settings";
import { toast } from "@/lib/stores/toast";
import { fakeFetch, json, type SentRequest } from "@/lib/testing/fake-fetch";
import { itinerary, trip } from "@/lib/testing/fixtures";
import { undoMutation } from "./changes";
import { chooseMutation, deleteMutation, itinerariesQuery } from "./itineraries";
import { queryKeys } from "./keys";
import { tripQuery, tripsQuery, updateBriefMutation } from "./trips";
import { observe, run, settled } from "./test-client";

let client: QueryClient;
beforeEach(() => {
  client = createQueryClient();
  settingsStore.save({ name: "Ann", token: "" });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The server, for the requests these tests make. */
function server(overrides: (req: SentRequest) => Response | null = () => null) {
  return fakeFetch((req) => {
    const own = overrides(req);
    if (own) return own;
    const path = req.url.split("?")[0];
    if (req.method === "GET" && path === "/api/trips") return json(200, { trips: [] });
    if (req.method === "GET" && path === "/api/trips/t1") return json(200, trip());
    if (req.method === "GET" && path === "/api/trips/t1/itineraries")
      return json(200, { itineraries: [{ id: "i1" }, { id: "gone" }, { id: "i2" }] });
    if (req.method === "GET" && path === "/api/itineraries/i1") return json(200, itinerary());
    if (req.method === "GET" && path === "/api/itineraries/i2") return json(200, itinerary({ id: "i2", name: "Copy" }));
    if (req.method === "GET" && path === "/api/itineraries/gone")
      return json(404, { error: { code: "not_found", message: "No itinerary." } });
    return json(200, { changeId: "c9", itinerary: itinerary(), trip: trip(), undone: { summary: "Deleted x" } });
  });
}

describe("itineraries query", () => {
  it("lists the ids, then reads each with its geometry; one deleted in between is left out", async () => {
    const { sent } = server();
    const { observer, unsubscribe } = observe(client, itinerariesQuery("t1"));
    const result = await settled(observer);
    expect(result.data?.map((i) => i.id)).toEqual(["i1", "i2"]);
    expect(sent.map((r) => r.url)).toEqual([
      "/api/trips/t1/itineraries",
      "/api/itineraries/i1?includeGeometry=true",
      "/api/itineraries/gone?includeGeometry=true",
      "/api/itineraries/i2?includeGeometry=true",
    ]);
    unsubscribe();
  });

  it("fails as a whole on any other error, for the screen to show", async () => {
    server((req) => (req.url.startsWith("/api/itineraries/i2") ? json(503, { error: { code: "unavailable", message: "Routing is down." } }) : null));
    const { observer, unsubscribe } = observe(client, itinerariesQuery("t1"));
    const result = await settled(observer);
    expect(result.error).toMatchObject({ code: "unavailable", message: "Routing is down." });
    unsubscribe();
  });
});

describe("mutations refetch the trip from the server", () => {
  it("choosing refetches the shown itineraries, the trip and the trip list", async () => {
    const { sent } = server();
    const a = observe(client, itinerariesQuery("t1"));
    const b = observe(client, tripQuery("t1"));
    const c = observe(client, tripsQuery);
    const shown = [a, b, c];
    const allSettled = () => Promise.all([settled(a.observer), settled(b.observer), settled(c.observer)]);
    await allSettled();
    sent.length = 0;

    await run(client, chooseMutation, { tripId: "t1", itineraryId: "i1", chosen: true });
    await allSettled();
    const urls = sent.map((r) => `${r.method} ${r.url.split("?")[0]}`);
    expect(urls[0]).toBe("POST /api/itineraries/i1/choose");
    expect(urls).toEqual(expect.arrayContaining(["GET /api/trips/t1/itineraries", "GET /api/trips/t1", "GET /api/trips"]));
    shown.forEach((s) => s.unsubscribe());
  });

  it("a failed mutation is a toast; the brief's errors are not (the form shows them)", async () => {
    server((req) => (req.method !== "GET" ? json(409, { error: { code: "conflict", message: "Nothing left to undo." } }) : null));
    const error = vi.spyOn(toast, "error");
    await run(client, undoMutation, { tripId: "t1" });
    expect(error).toHaveBeenCalledWith("Nothing left to undo.");
    error.mockClear();
    await run(client, updateBriefMutation, { tripId: "t1", patch: { origin: { name: "Atlantis" } } });
    expect(error).not.toHaveBeenCalled();
  });

  it("a 401 opens the token sheet instead of a toast", async () => {
    server(() => json(401, { error: "Unauthorized" }));
    const error = vi.spyOn(toast, "error");
    await run(client, chooseMutation, { tripId: "t1", itineraryId: "i1", chosen: true });
    expect(error).not.toHaveBeenCalled();
    expect(settingsStore.sheet).toBe("token");
  });

  it("deleting offers Undo, which undoes exactly that change", async () => {
    const { sent } = server((req) =>
      req.method === "DELETE" ? json(200, { changeId: "c7", tripId: "t1", deletedItineraryId: "i1" }) : null,
    );
    const info = vi.spyOn(toast, "info");
    await run(client, deleteMutation, { tripId: "t1", itineraryId: "i1", name: "Slow South" });
    expect(info).toHaveBeenCalledWith('Deleted "Slow South".', expect.objectContaining({ label: "Undo" }));
    const action = info.mock.calls[0]![1]!;
    action.run();
    await vi.waitFor(() => expect(sent.some((r) => r.url === "/api/trips/t1/undo")).toBe(true));
    expect(sent.find((r) => r.url === "/api/trips/t1/undo")!.body).toEqual({ changeId: "c7" });
  });

  it("invalidates the trip's queries even when none is shown, so they refetch when next shown", async () => {
    server();
    client.setQueryData(queryKeys.itineraries("t1"), []);
    await run(client, chooseMutation, { tripId: "t1", itineraryId: "i1", chosen: false });
    expect(client.getQueryState(queryKeys.itineraries("t1"))?.isInvalidated).toBe(true);
  });
});
