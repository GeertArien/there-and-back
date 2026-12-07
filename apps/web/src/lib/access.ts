// Gaining and losing trips while the app is open (sign-in mode, decision
// 51). Three things can say a trip is no longer mine: the per-user stream
// (with the change's summary), the trip's own stream (the server sends
// `access` and closes it), and a refetch that answers 404. They usually
// arrive together, so the first one is acted on and the rest are ignored
// for a moment. Losing access is not an error: one calm sentence, and the
// trips list when the trip was on screen.
import type { QueryClient } from "@tanstack/react-query";
import { queryKeys } from "@/lib/queries/keys";
import { tripsQuery } from "@/lib/queries/trips";
import { grantedNotice, ownerOf, revokedNotice, type KnownTrip } from "@/lib/sharing";
import { toast } from "@/lib/stores/toast";
import type { TripDetail, TripListItem } from "@/lib/types";

/** How the app moves, given by the mounted watcher (components/AccessWatcher.tsx). */
export interface AccessNavigator {
  pathname(): string;
  /** To the trips list, which shows `notice` at its top. */
  goToTrips(notice: string): void;
}

let navigator: AccessNavigator | null = null;

/** The watcher registers how to navigate; returns the function that unregisters. */
export function setAccessNavigator(next: AccessNavigator): () => void {
  navigator = next;
  return () => {
    if (navigator === next) navigator = null;
  };
}

/** The same trip again within this long is the same loss, told by another channel. */
const REPEAT_MS = 10_000;
const handled = new Map<string, number>();
/** Trips whose queries go once their page has closed (removing them sooner would refetch them). */
const forgetLater = new Set<string>();

/** For tests: forget what has been handled. */
export function resetAccess(): void {
  handled.clear();
  forgetLater.clear();
  navigator = null;
}

/** Whether `pathname` is one of the trip's pages. */
export function isOnTrip(pathname: string, tripId: string): boolean {
  const base = `/trips/${encodeURIComponent(tripId)}`;
  return pathname === base || pathname.startsWith(`${base}/`);
}

/** The trip's title and owner from what this device has loaded, for the notices. */
export function knownTrip(client: QueryClient, tripId: string): KnownTrip {
  const detail = client.getQueryData<TripDetail>(queryKeys.tripDetail(tripId));
  const listed = client.getQueryData<TripListItem[]>(queryKeys.trips)?.find((t) => t.id === tripId);
  const owner = ownerOf(detail?.members ?? listed?.members ?? []);
  return { title: detail?.title ?? listed?.title, ownerName: owner?.displayName };
}

/**
 * This trip is no longer mine (unshared, or I left elsewhere, e.g. through
 * the assistant). On one of its pages: to the trips with the notice;
 * anywhere else: the notice as a quiet toast. The trip leaves the list and
 * the cache.
 */
export function lostAccess(client: QueryClient, tripId: string, summary?: string | null): void {
  const now = Date.now();
  const last = handled.get(tripId);
  if (last !== undefined && now - last < REPEAT_MS) return;
  handled.set(tripId, now);

  const notice = revokedNotice(knownTrip(client, tripId), summary);
  client.setQueryData<TripListItem[]>(queryKeys.trips, (trips) => trips?.filter((t) => t.id !== tripId));
  void client.invalidateQueries({ queryKey: queryKeys.trips });
  if (navigator && isOnTrip(navigator.pathname(), tripId)) {
    forgetLater.add(tripId);
    navigator.goToTrips(notice);
  } else {
    forget(client, tripId);
    toast.info(notice);
  }
}

/**
 * How long the trip's own stream waits before acting on the end of access.
 * The per-user stream usually says the same a moment earlier or later, and
 * only it can say who did it; this lets its sentence win.
 */
export const TRIP_STREAM_GRACE_MS = 400;

/** The trip's stream said access ended: act soon, unless the per-user stream does first. */
export function lostAccessSoon(client: QueryClient, tripId: string, wait = TRIP_STREAM_GRACE_MS): void {
  setTimeout(() => lostAccess(client, tripId), wait);
}

/**
 * I left the trip from its Sharing page: the page says so itself, so the
 * streams' echo of it is ignored.
 */
export function leftTrip(client: QueryClient, tripId: string): void {
  handled.set(tripId, Date.now());
  client.setQueryData<TripListItem[]>(queryKeys.trips, (trips) => trips?.filter((t) => t.id !== tripId));
  void client.invalidateQueries({ queryKey: queryKeys.trips });
  forgetLater.add(tripId);
}

/** After a navigation: drop the queries of lost trips whose pages have closed. */
export function forgetClosedTrips(client: QueryClient, pathname: string): void {
  for (const tripId of forgetLater) {
    if (isOnTrip(pathname, tripId)) continue;
    forgetLater.delete(tripId);
    forget(client, tripId);
  }
}

function forget(client: QueryClient, tripId: string): void {
  client.removeQueries({ queryKey: queryKeys.trip(tripId) });
}

/** A trip was shared with me: the list loads again and a quiet toast says whose. */
export async function gainedAccess(client: QueryClient, tripId: string): Promise<void> {
  handled.delete(tripId);
  try {
    await client.fetchQuery({ ...tripsQuery, staleTime: 0 });
  } catch {
    // The toast still says it; the list catches up on its next load.
  }
  toast.info(grantedNotice(knownTrip(client, tripId)));
}

/**
 * A refetch of one of the trip's queries answered 404 while it had data on
 * screen. The trip itself gone means access ended (trips cannot be
 * deleted); a 404 for something inside it (a deleted place) is an ordinary
 * error, told by `otherwise`.
 */
export async function checkLostTrip(
  client: QueryClient,
  tripId: string,
  isTripItself: boolean,
  fetchTrip: (tripId: string) => Promise<unknown>,
  otherwise: () => void,
): Promise<void> {
  if (isTripItself) return lostAccess(client, tripId);
  try {
    await fetchTrip(tripId);
    otherwise();
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code === "not_found") lostAccess(client, tripId);
    else otherwise();
  }
}
