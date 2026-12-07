import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { forgetClosedTrips, gainedAccess, lostAccess, setAccessNavigator } from "@/lib/access";
import { keepOpen, type LiveEvent } from "@/lib/live";
import { queryKeys } from "@/lib/queries/keys";

/** What the per-user stream's events do: the trips list follows what is shared with me. */
export function accessHandler(client: QueryClient) {
  return (event: LiveEvent) => {
    // Opened, or opened again after a drop: something may have changed meanwhile.
    if (event.type === "user-hello") void client.invalidateQueries({ queryKey: queryKeys.trips });
    if (event.type !== "access") return;
    if (event.change === "granted") void gainedAccess(client, event.tripId);
    else lostAccess(client, event.tripId, event.summary);
  };
}

/**
 * Signed in only (App.tsx): keeps my own stream open, so a trip shared with
 * me appears and one taken away disappears without a reload, and lets
 * lib/access.ts move to the trips list when the open trip is taken away.
 * Renders nothing.
 */
export function AccessWatcher() {
  const client = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const pathname = useRef(location.pathname);

  useEffect(() => {
    pathname.current = location.pathname;
    forgetClosedTrips(client, location.pathname);
  }, [client, location.pathname]);

  useEffect(
    () =>
      setAccessNavigator({
        pathname: () => pathname.current,
        // Replacing the trip's page: Back must not lead into a trip that is gone.
        goToTrips: (notice) => void navigate("/trips", { replace: true, state: { notice } }),
      }),
    [navigate],
  );

  useEffect(() => keepOpen("/events", accessHandler(client)), [client]);

  return null;
}
