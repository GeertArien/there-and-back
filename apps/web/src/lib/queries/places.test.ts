import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QueryClient } from "@tanstack/react-query";
import { createQueryClient } from "@/lib/query-client";
import { liveHandler } from "@/lib/live";
import { settingsStore } from "@/lib/stores/settings";
import { toast } from "@/lib/stores/toast";
import { fakeFetch, json, type SentRequest } from "@/lib/testing/fake-fetch";
import { itinerary, place } from "@/lib/testing/fixtures";
import {
  addCommentMutation,
  createPlaceMutation,
  deletePlaceMutation,
  placeQuery,
  placesListQuery,
  pictureMutation,
  refreshPicturesMutation,
  regionMutation,
  removeCommentMutation,
  starsMutation,
  updateCommentMutation,
} from "./places";
import { addStopMutation } from "./stops";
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
    if (req.method === "GET" && path === "/api/trips/t1/places") return json(200, { places: [place()] });
    if (req.method === "GET" && path === "/api/places/p-bath") return json(200, place());
    if (req.method === "DELETE" && path === "/api/places/p-bath") return json(200, { changeId: "c9", tripId: "t1", deletedPlaceId: "p-bath" });
    return json(200, { changeId: "c9", commentId: "c2", place: place() });
  });
}

const mutationRequests = (sent: SentRequest[]) =>
  sent.filter((r) => r.method !== "GET").map((r) => ({ method: r.method, url: r.url, body: r.body }));

describe("place and comment mutations send what the tools take", () => {
  it.each([
    [
      "create",
      createPlaceMutation,
      { tripId: "t1", input: { name: "Whitby", country: "GB" } },
      { method: "POST", url: "/api/trips/t1/places", body: { name: "Whitby", country: "GB" } },
    ],
    [
      "stars",
      starsMutation,
      { tripId: "t1", placeId: "p-bath", name: "Bath", stars: 2 },
      { method: "PATCH", url: "/api/places/p-bath", body: { stars: 2 } },
    ],
    [
      "no stars",
      starsMutation,
      { tripId: "t1", placeId: "p-bath", name: "Bath", stars: 0 },
      { method: "PATCH", url: "/api/places/p-bath", body: { stars: 0 } },
    ],
    [
      "a typed region",
      regionMutation,
      { tripId: "t1", placeId: "p-bath", name: "Bath", region: "Cotswolds" },
      { method: "PATCH", url: "/api/places/p-bath", body: { region: "Cotswolds" } },
    ],
    [
      "the region looked up again",
      regionMutation,
      { tripId: "t1", placeId: "p-bath", name: "Bath", region: null },
      { method: "PATCH", url: "/api/places/p-bath", body: { region: null } },
    ],
    [
      "a cover",
      pictureMutation,
      { tripId: "t1", placeId: "p-bath", name: "Bath", change: { kind: "cover", url: "https://x/b.jpg" } },
      { method: "PATCH", url: "/api/places/p-bath", body: { coverImageUrl: "https://x/b.jpg" } },
    ],
    [
      "a hidden picture, the whole list",
      pictureMutation,
      { tripId: "t1", placeId: "p-bath", name: "Bath", change: { kind: "hide", url: "https://x/b.jpg", hidden: ["https://x/a.jpg"], cover: null } },
      { method: "PATCH", url: "/api/places/p-bath", body: { hiddenImageUrls: ["https://x/a.jpg", "https://x/b.jpg"] } },
    ],
    [
      "the cover hidden: the next one becomes the cover",
      pictureMutation,
      { tripId: "t1", placeId: "p-bath", name: "Bath", change: { kind: "hide", url: "https://x/b.jpg", hidden: [], cover: "https://x/b.jpg" } },
      { method: "PATCH", url: "/api/places/p-bath", body: { hiddenImageUrls: ["https://x/b.jpg"], coverImageUrl: null } },
    ],
    [
      "a hidden picture shown again",
      pictureMutation,
      { tripId: "t1", placeId: "p-bath", name: "Bath", change: { kind: "show", url: "https://x/b.jpg", hidden: ["https://x/a.jpg", "https://x/b.jpg"] } },
      { method: "PATCH", url: "/api/places/p-bath", body: { hiddenImageUrls: ["https://x/a.jpg"] } },
    ],
    [
      "look for pictures again",
      refreshPicturesMutation,
      { tripId: "t1", placeId: "p-bath", name: "Bath" },
      { method: "POST", url: "/api/places/p-bath/images/refresh", body: {} },
    ],
    ["delete", deletePlaceMutation, { tripId: "t1", placeId: "p-bath", name: "Bath" }, { method: "DELETE", url: "/api/places/p-bath", body: undefined }],
    [
      "comment",
      addCommentMutation,
      { tripId: "t1", placeId: "p-bath", name: "Bath", text: "Lovely." },
      { method: "POST", url: "/api/places/p-bath/comments", body: { text: "Lovely." } },
    ],
    [
      "edit comment",
      updateCommentMutation,
      { tripId: "t1", commentId: "c1", text: "Lovely, even in the rain." },
      { method: "PATCH", url: "/api/comments/c1", body: { text: "Lovely, even in the rain." } },
    ],
    ["remove comment", removeCommentMutation, { tripId: "t1", commentId: "c1" }, { method: "DELETE", url: "/api/comments/c1", body: undefined }],
  ] as const)("%s", async (_name, options, vars, expected) => {
    const { sent } = server();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await run(client, options as any, vars);
    expect(mutationRequests(sent)).toEqual([expected]);
  });
});

describe("after a change to a place", () => {
  it("the notice offers Undo for exactly that change", async () => {
    const { sent } = server((req) => (req.url === "/api/trips/t1/undo" ? json(200, { undone: { summary: "Gave Bath 2 stars" }, itineraries: [] }) : null));
    const info = vi.spyOn(toast, "info");
    await run(client, starsMutation, { tripId: "t1", placeId: "p-bath", name: "Bath", stars: 2 });
    expect(info).toHaveBeenCalledWith("Gave Bath 2 stars.", expect.objectContaining({ label: "Undo" }));
    info.mock.calls[0]![1]!.run();
    await vi.waitFor(() => expect(sent.find((r) => r.url === "/api/trips/t1/undo")?.body).toEqual({ changeId: "c9" }));
  });

  it("says stars, pictures and regions in plain words; looking for pictures again has nothing to undo", async () => {
    server();
    const info = vi.spyOn(toast, "info");
    await run(client, starsMutation, { tripId: "t1", placeId: "p-bath", name: "Bath", stars: 0 });
    expect(info).toHaveBeenLastCalledWith("Removed Bath's stars.", expect.objectContaining({ label: "Undo" }));
    await run(client, pictureMutation, { tripId: "t1", placeId: "p-bath", name: "Bath", change: { kind: "cover", url: "https://x/b.jpg" } });
    expect(info).toHaveBeenLastCalledWith("New cover picture for Bath.", expect.objectContaining({ label: "Undo" }));
    await run(client, regionMutation, { tripId: "t1", placeId: "p-bath", name: "Bath", region: "Cotswolds" });
    expect(info).toHaveBeenLastCalledWith("Bath is now listed under Cotswolds.", expect.objectContaining({ label: "Undo" }));
    await run(client, refreshPicturesMutation, { tripId: "t1", placeId: "p-bath", name: "Bath" });
    expect(info).toHaveBeenLastCalledWith("Looking for pictures of Bath again.");
  });

  it("refetches the shown Places list and place page, also on someone else's live change", async () => {
    const { sent } = server();
    const list = observe(client, placesListQuery("t1"));
    const page = observe(client, placeQuery("t1", "p-bath"));
    await settled(list.observer);
    await settled(page.observer);
    sent.length = 0;
    await run(client, addCommentMutation, { tripId: "t1", placeId: "p-bath", name: "Bath", text: "Lovely." });
    expect(sent.map((r) => `${r.method} ${r.url}`)).toEqual(
      expect.arrayContaining(["GET /api/trips/t1/places", "GET /api/places/p-bath"]),
    );

    sent.length = 0;
    vi.spyOn(toast, "info").mockImplementation(() => 0);
    liveHandler(client, "t1")(
      { type: "change", tripId: "t1", seq: 9, changeId: "c10", action: "add_place_comment", summary: "Ben commented on Bath", actor: { kind: "person", label: "Ben" } },
    );
    await vi.waitFor(() =>
      expect(sent.map((r) => `${r.method} ${r.url}`)).toEqual(expect.arrayContaining(["GET /api/trips/t1/places", "GET /api/places/p-bath"])),
    );
    list.unsubscribe();
    page.unsubscribe();
  });

  it("says the server's notices about a reused place as quiet notices of their own", async () => {
    server(() => json(200, { changeId: "c5", itinerary: itinerary(), notices: ["Bath was already a place of this trip, so its description was kept."] }));
    const info = vi.spyOn(toast, "info");
    await run(client, addStopMutation, { tripId: "t1", itineraryId: "i1", itineraryName: "Slow South", input: { placeName: "Bath", nights: 2 } });
    expect(info).toHaveBeenCalledWith('Added Bath to "Slow South".', expect.objectContaining({ label: "Undo" }));
    expect(info).toHaveBeenCalledWith("Bath was already a place of this trip, so its description was kept.");
  });

  it("a place the trip already has is the form's to handle, not a toast", async () => {
    server((req) =>
      req.method === "POST"
        ? json(409, { error: { code: "conflict", message: "Bath is already a place of this trip.", details: { placeId: "p-bath" } } })
        : null,
    );
    const error = vi.spyOn(toast, "error");
    await run(client, createPlaceMutation, { tripId: "t1", input: { name: "Bath" } });
    expect(error).not.toHaveBeenCalled();
  });
});
