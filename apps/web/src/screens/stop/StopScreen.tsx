import { useEffect } from "react";
import { Link, useLocation, useParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { buttonVariants } from "@/components/ui/button";
import { LoadState } from "@/components/LoadState";
import { StopDetail } from "@/components/stop/StopDetail";
import { itinerariesQuery } from "@/lib/queries/itineraries";
import { tripQuery } from "@/lib/queries/trips";
import { backTarget, type FromState } from "@/lib/stop-paths";
import { BackLink } from "./BackLink";

/**
 * A stop's page, `/trips/:tripId/route/stops/:stopId`: full page on a phone,
 * with a back link to where it was opened from. The stop is found in the
 * trip's itineraries (the query Itineraries and the itinerary's page use), so it follows live
 * changes; once it is gone (removed, or a change undone elsewhere) the page
 * says so.
 */
export function StopScreen() {
  const { tripId = "", stopId = "" } = useParams();
  const location = useLocation();
  const trip = useQuery(tripQuery(tripId));
  const itineraries = useQuery(itinerariesQuery(tripId));
  // A new page starts at its top, not where the list it came from was scrolled to.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [stopId]);

  if (!itineraries.data) return <LoadState query={itineraries} what="the stop" />;

  const itinerary = itineraries.data.find((it) => it.stops.some((s) => s.id === stopId));
  const stop = itinerary?.stops.find((s) => s.id === stopId);
  // Links from this page come back to it; its own back link keeps where it came from.
  const linkState: FromState = { from: location.pathname };

  return (
    <div className="flex flex-col gap-4">
      <BackLink tripId={tripId} />
      {itinerary && stop ? (
        <StopDetail
          tripId={tripId}
          itinerary={itinerary}
          stop={stop}
          transportMode={trip.data?.transportMode ?? "car"}
          linkState={linkState}
        />
      ) : (
        <div className="flex flex-col items-start gap-3 py-6">
          <p>This stop is not in any itinerary any more. It was removed, or a change was undone.</p>
          <Link to={backTarget(tripId, location.state).to} className={buttonVariants({ variant: "outline" })}>
            Back to the route
          </Link>
        </div>
      )}
    </div>
  );
}
