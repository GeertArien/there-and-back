// Gaining and losing trips while the app is open (sign-in mode): the three
// channels that can say so act once between them, the open trip makes way
// for the trips list, and nothing of it is an error.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { accessHandler } from "@/components/AccessWatcher";
import { ApiError } from "./api";
import { TRIP_STREAM_GRACE_MS, checkLostTrip, forgetClosedTrips, gainedAccess, isOnTrip, leftTrip, lostAccess, resetAccess, setAccessNavigator } from "./access";
import { liveHandler } from "./live";
import { createQueryClient } from "./query-client";
import { tripQuery } from "./queries/trips";
import { authStore } from "./stores/auth";
import { queryKeys } from "./queries/keys";
import { toast } from "./stores/toast";
import { trip } from "./testing/fixtures";
import { fakeFetch, json } from "./testing/fake-fetch";
import type { TripListItem } from "./types";

const ann = { userId: "u-ann", username: "ann", displayName: "Ann", role: "owner" as const };
const bob = { userId: "u-bob", username: "bob", displayName: "Bob", role: "member" as const };
const listed = (id: string, title: string): TripListItem => ({
  id,
  title,
  startDate: null,
  originName: null,
  totalNights: null,
  updatedAt: "2026-12-01T10:00:00.000Z",
  cover: [],
  role: "member",
  members: [ann, bob],
});

let client: QueryClient;
let path: string;
let wentTo: string[];
beforeEach(() => {
  resetAccess();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  path = "/trips";
  wentTo = [];
  setAccessNavigator({ pathname: () => path, goToTrips: (notice) => wentTo.push(notice) });
  for (const t of toast.state.items) toast.dismiss(t.id);
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const t of toast.state.items) toast.dismiss(t.id);
});

const toasts = () => toast.state.items.map((t) => `${t.kind}: ${t.message}`);

describe("losing a trip", () => {
  it("knows which pages are the trip's", () => {
    expect(isOnTrip("/trips/t1", "t1")).toBe(true);
    expect(isOnTrip("/trips/t1/route/brief", "t1")).toBe(true);
    expect(isOnTrip("/trips/t10/route/brief", "t1")).toBe(false);
    expect(isOnTrip("/trips", "t1")).toBe(false);
  });

  it("with the trip open: to the trips list with a sentence naming the owner, no toast", () => {
    path = "/trips/t1/route/brief";
    client.setQueryData(queryKeys.tripDetail("t1"), trip({ title: "UK road trip", role: "member", members: [ann, bob] }));
    client.setQueryData(queryKeys.trips, [listed("t1", "UK road trip"), listed("t2", "Alps")]);

    lostAccess(client, "t1", "Stopped sharing the trip with Bob (bob)");
    expect(wentTo).toEqual(['Ann stopped sharing "UK road trip" with you.']);
    expect(toasts()).toEqual([]);
    expect(client.getQueryData<TripListItem[]>(queryKeys.trips)!.map((t) => t.id)).toEqual(["t2"]);
    // The trip's queries stay until its page has closed, so they do not refetch under it.
    expect(client.getQueryData(queryKeys.tripDetail("t1"))).toBeDefined();
    forgetClosedTrips(client, "/trips/t1/route/brief");
    expect(client.getQueryData(queryKeys.tripDetail("t1"))).toBeDefined();
    forgetClosedTrips(client, "/trips");
    expect(client.getQueryData(queryKeys.tripDetail("t1"))).toBeUndefined();
  });

  it("anywhere else: a quiet toast, and the trip leaves the list", () => {
    client.setQueryData(queryKeys.trips, [listed("t1", "UK road trip")]);
    lostAccess(client, "t1", "Stopped sharing the trip with Bob (bob)");
    expect(wentTo).toEqual([]);
    expect(toasts()).toEqual(['info: Ann stopped sharing "UK road trip" with you.']);
    expect(client.getQueryData<TripListItem[]>(queryKeys.trips)).toEqual([]);
  });

  it("acts once when the per-user stream, the trip's stream and a refetch all say it", () => {
    path = "/trips/t1/route/brief";
    client.setQueryData(queryKeys.tripDetail("t1"), trip({ title: "UK road trip", role: "member", members: [ann, bob] }));
    vi.useFakeTimers();
    try {
      // The trip's stream first: it waits a moment for the per-user stream, which can say who.
      liveHandler(client, "t1")({ type: "access", tripId: "t1", change: "revoked", summary: null });
      expect(wentTo).toEqual([]);
      accessHandler(client)({ type: "access", tripId: "t1", change: "revoked", summary: "Stopped sharing the trip with Bob (bob)" });
      lostAccess(client, "t1");
      vi.advanceTimersByTime(TRIP_STREAM_GRACE_MS);
      expect(wentTo).toEqual(['Ann stopped sharing "UK road trip" with you.']);
      expect(toasts()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("from the trip's own stream alone: a sentence that does not guess who", () => {
    path = "/trips/t1/route/places";
    client.setQueryData(queryKeys.tripDetail("t1"), trip({ title: "UK road trip", role: "member", members: [ann, bob] }));
    vi.useFakeTimers();
    try {
      liveHandler(client, "t1")({ type: "access", tripId: "t1", change: "revoked", summary: null });
      vi.advanceTimersByTime(TRIP_STREAM_GRACE_MS);
      expect(wentTo).toEqual(['"UK road trip" is no longer shared with you.']);
    } finally {
      vi.useRealTimers();
    }
  });

  it("after leaving from the Sharing page, the streams' echo says nothing more", () => {
    path = "/trips/t1/route/sharing";
    client.setQueryData(queryKeys.trips, [listed("t1", "UK road trip")]);
    leftTrip(client, "t1");
    accessHandler(client)({ type: "access", tripId: "t1", change: "revoked", summary: "Bob left the trip" });
    expect(wentTo).toEqual([]);
    expect(toasts()).toEqual([]);
    expect(client.getQueryData<TripListItem[]>(queryKeys.trips)).toEqual([]);
  });

  it("a 404 on refresh: the trip itself gone is lost access; something inside it gone is an ordinary error", async () => {
    const otherwise = vi.fn();
    client.setQueryData(queryKeys.trips, [listed("t1", "UK road trip")]);
    await checkLostTrip(client, "t1", false, async () => ({ id: "t1" }), otherwise);
    expect(otherwise).toHaveBeenCalledOnce();
    expect(toasts()).toEqual([]);

    await checkLostTrip(client, "t1", false, async () => {
      throw new ApiError(404, "not_found", "Not found.");
    }, otherwise);
    expect(otherwise).toHaveBeenCalledOnce();
    expect(toasts()).toEqual(['info: "UK road trip" is no longer shared with you.']);
  });
});

describe("the query client, signed in", () => {
  const auth = authStore as unknown as { setState(s: object): void };
  afterEach(() => auth.setState({ mode: "single-user", user: null }));

  it("takes a 404 on refreshing a trip that was on screen as lost access, not as an error", async () => {
    auth.setState({ mode: "oidc", user: { id: "u-bob", username: "bob", displayName: "Bob", email: null, isAdmin: false } });
    fakeFetch(() => json(404, { error: { code: "not_found", message: 'No trip with id "t1".' } }));
    const real = createQueryClient();
    real.setQueryData(queryKeys.tripDetail("t1"), trip({ title: "UK road trip", role: "member", members: [ann, bob] }));
    await real.fetchQuery({ ...tripQuery("t1"), staleTime: 0 }).catch(() => undefined);
    await vi.waitFor(() => expect(toasts()).toEqual(['info: "UK road trip" is no longer shared with you.']));
  });

  it("in single-user mode keeps the old error toast", async () => {
    fakeFetch(() => json(404, { error: { code: "not_found", message: 'No trip with id "t1".' } }));
    const real = createQueryClient();
    real.setQueryData(queryKeys.tripDetail("t1"), trip());
    await real.fetchQuery({ ...tripQuery("t1"), staleTime: 0 }).catch(() => undefined);
    expect(toasts()).toEqual(['error: No trip with id "t1".']);
  });
});

describe("gaining a trip", () => {
  it("loads the list again and says whose trip it is", async () => {
    fakeFetch((req) => (req.url === "/api/trips" ? json(200, { trips: [listed("t3", "Brittany")] }) : json(404, {})));
    await gainedAccess(client, "t3");
    expect(client.getQueryData<TripListItem[]>(queryKeys.trips)!.map((t) => t.title)).toEqual(["Brittany"]);
    expect(toasts()).toEqual(['info: Ann shared "Brittany" with you.']);
  });

  it("a trip shared again after it was taken away is told again when lost again", async () => {
    fakeFetch(() => json(200, { trips: [listed("t1", "UK road trip")] }));
    lostAccess(client, "t1");
    await gainedAccess(client, "t1");
    lostAccess(client, "t1", "Stopped sharing the trip with Bob (bob)");
    expect(toasts().at(-1)).toBe('info: Ann stopped sharing "UK road trip" with you.');
  });

  it("refreshes the list whenever my stream (re)opens", async () => {
    const spy = vi.spyOn(client, "invalidateQueries");
    accessHandler(client)({ type: "user-hello", userId: "u-bob" });
    expect(spy).toHaveBeenCalledWith({ queryKey: queryKeys.trips });
  });
});
