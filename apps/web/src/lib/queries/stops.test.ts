import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QueryClient } from "@tanstack/react-query";
import { createQueryClient } from "@/lib/query-client";
import { settingsStore } from "@/lib/stores/settings";
import { toast } from "@/lib/stores/toast";
import { fakeFetch, json, type SentRequest } from "@/lib/testing/fake-fetch";
import { itinerary } from "@/lib/testing/fixtures";
import { copyMutation, itinerariesQuery } from "./itineraries";
import {
  addIdeaMutation,
  addStopMutation,
  bookAheadMutation,
  moveStopMutation,
  placesQuery,
  removeIdeaMutation,
  removeStopMutation,
  stopNightsMutation,
  updateIdeaMutation,
  updateStopMutation,
} from "./stops";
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

function server(overrides: (req: SentRequest) => Response | null = () => null) {
  return fakeFetch((req) => {
    const own = overrides(req);
    if (own) return own;
    const path = req.url.split("?")[0];
    if (req.method === "GET" && path === "/api/trips/t1/itineraries") return json(200, { itineraries: [{ id: "i1" }] });
    if (req.method === "GET" && path === "/api/itineraries/i1") return json(200, itinerary());
    if (req.method === "GET" && path === "/api/places") return json(200, { places: [{ name: "York", label: "York, England", lat: 53.9, lon: -1.07 }] });
    if (path === "/api/trips/t1/undo") return json(200, { undone: { summary: "Moved Bath" }, itineraries: [] });
    return json(200, { changeId: "c5", ideaId: "d1", itinerary: itinerary() });
  });
}

const mutationRequests = (sent: SentRequest[]) =>
  sent.filter((r) => r.method !== "GET").map((r) => ({ method: r.method, url: r.url, body: r.body }));

describe("stop and idea mutations send what the tools take", () => {
  it.each([
    [
      "move within",
      moveStopMutation,
      { tripId: "t1", stopId: "s2", placeName: "Bath", position: 0 },
      { method: "POST", url: "/api/stops/s2/move", body: { position: 0 } },
    ],
    [
      "move between",
      moveStopMutation,
      { tripId: "t1", stopId: "s2", placeName: "Bath", position: 3, toItineraryId: "i2", toItineraryName: "North" },
      { method: "POST", url: "/api/stops/s2/move", body: { toItineraryId: "i2", position: 3 } },
    ],
    [
      "nights",
      stopNightsMutation,
      { tripId: "t1", stopId: "s1", placeName: "Canterbury", nights: 4 },
      { method: "PATCH", url: "/api/stops/s1", body: { nights: 4 } },
    ],
    [
      "edit",
      updateStopMutation,
      { tripId: "t1", stopId: "s1", placeName: "Canterbury", patch: { placeName: "Rye", reason: "Cobbles." } },
      { method: "PATCH", url: "/api/stops/s1", body: { placeName: "Rye", reason: "Cobbles." } },
    ],
    [
      "add stop",
      addStopMutation,
      { tripId: "t1", itineraryId: "i1", itineraryName: "Slow South", input: { placeName: "York", nights: 2, country: "GB" } },
      { method: "POST", url: "/api/itineraries/i1/stops", body: { placeName: "York", nights: 2, country: "GB" } },
    ],
    ["remove stop", removeStopMutation, { tripId: "t1", stopId: "s1", placeName: "Canterbury" }, { method: "DELETE", url: "/api/stops/s1", body: undefined }],
    [
      "add idea",
      addIdeaMutation,
      { tripId: "t1", stopId: "s2", input: { title: "Roman Baths", link: "https://romanbaths.co.uk", bookAhead: true } },
      { method: "POST", url: "/api/stops/s2/ideas", body: { title: "Roman Baths", link: "https://romanbaths.co.uk", bookAhead: true } },
    ],
    [
      "edit idea",
      updateIdeaMutation,
      { tripId: "t1", ideaId: "d1", title: "Roman Baths", patch: { link: null } },
      { method: "PATCH", url: "/api/ideas/d1", body: { link: null } },
    ],
    [
      "book ahead",
      bookAheadMutation,
      { tripId: "t1", ideaId: "d1", title: "Roman Baths", bookAhead: false },
      { method: "PATCH", url: "/api/ideas/d1", body: { bookAhead: false } },
    ],
    ["remove idea", removeIdeaMutation, { tripId: "t1", ideaId: "d1", title: "Roman Baths" }, { method: "DELETE", url: "/api/ideas/d1", body: undefined }],
  ] as const)("%s", async (_name, options, vars, expected) => {
    const { sent } = server();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await run(client, options as any, vars);
    expect(mutationRequests(sent)).toEqual([expected]);
  });
});

describe("after a change", () => {
  it("refetches the shown itineraries before it resolves, so a temporary order can wait for the real one", async () => {
    const { sent } = server();
    const shown = observe(client, itinerariesQuery("t1"));
    await settled(shown.observer);
    sent.length = 0;
    await run(client, moveStopMutation, { tripId: "t1", stopId: "s2", placeName: "Bath", position: 0 });
    // Resolved: the refetch is already done, not merely started.
    expect(sent.map((r) => `${r.method} ${r.url.split("?")[0]}`)).toEqual([
      "POST /api/stops/s2/move",
      "GET /api/trips/t1/itineraries",
      "GET /api/itineraries/i1",
    ]);
    shown.unsubscribe();
  });

  it("the notice offers Undo for exactly that change", async () => {
    const { sent } = server();
    const info = vi.spyOn(toast, "info");
    await run(client, moveStopMutation, { tripId: "t1", stopId: "s2", placeName: "Bath", position: 3, toItineraryId: "i2", toItineraryName: "North" });
    expect(info).toHaveBeenCalledWith('Moved Bath to "North".', expect.objectContaining({ label: "Undo" }));
    info.mock.calls[0]![1]!.run();
    await vi.waitFor(() => expect(sent.some((r) => r.url === "/api/trips/t1/undo")).toBe(true));
    expect(sent.find((r) => r.url === "/api/trips/t1/undo")!.body).toEqual({ changeId: "c5" });
    await vi.waitFor(() => expect(info).toHaveBeenCalledWith("Undid: Moved Bath."));
  });

  it("an undo refused because of a later change shows the server's message", async () => {
    server((req) =>
      req.url === "/api/trips/t1/undo"
        ? json(409, { error: { code: "conflict", message: "A later change touched the same itinerary." } })
        : null,
    );
    const info = vi.spyOn(toast, "info");
    const error = vi.spyOn(toast, "error");
    await run(client, removeStopMutation, { tripId: "t1", stopId: "s1", placeName: "Canterbury" });
    expect(info).toHaveBeenCalledWith("Removed Canterbury.", expect.objectContaining({ label: "Undo" }));
    info.mock.calls[0]![1]!.run();
    await vi.waitFor(() => expect(error).toHaveBeenCalledWith("A later change touched the same itinerary."));
  });

  it("copying an itinerary (Compare and Mix) offers Undo too", async () => {
    server();
    const info = vi.spyOn(toast, "info");
    await run(client, copyMutation, { tripId: "t1", itineraryId: "i1", name: "Slow South (copy)" });
    expect(info).toHaveBeenCalledWith('Copied as "Slow South (copy)".', expect.objectContaining({ label: "Undo" }));
  });
});

describe("errors", () => {
  it("a failed move or nights change is a toast; the forms' errors are not (they show them inline)", async () => {
    server((req) => (req.method !== "GET" ? json(400, { error: { code: "invalid_input", message: "The position must be a whole number from 0 to 2." } }) : null));
    const error = vi.spyOn(toast, "error");
    await run(client, moveStopMutation, { tripId: "t1", stopId: "s2", placeName: "Bath", position: 7 });
    expect(error).toHaveBeenCalledWith("The position must be a whole number from 0 to 2.");
    error.mockClear();
    await run(client, addStopMutation, { tripId: "t1", itineraryId: "i1", itineraryName: "x", input: { placeName: "Atlantis", nights: 1 } });
    await run(client, addIdeaMutation, { tripId: "t1", stopId: "s1", input: { title: "x", link: "ftp://x" } });
    expect(error).not.toHaveBeenCalled();
  });
});

describe("find_place", () => {
  it("asks GET /api/places with the query and country", async () => {
    const { sent } = server();
    const places = await client.fetchQuery(placesQuery(" York ", "gb"));
    expect(places[0]!.label).toBe("York, England");
    expect(sent[0]!.url).toBe("/api/places?query=York&country=gb&limit=5");
  });
});
