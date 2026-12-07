import { useEffect } from "react";
import { Link, useParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { buttonVariants } from "@/components/ui/button";
import { LoadState } from "@/components/LoadState";
import { PlaceDetail } from "@/components/place/PlaceDetail";
import { ApiError } from "@/lib/api";
import { placeQuery } from "@/lib/queries/places";
import { placesPath } from "@/lib/stop-paths";
import { BackLink } from "@/screens/stop/BackLink";

/**
 * A place's page, `/trips/:tripId/route/places/:placeId`, reached from the
 * Places list, a stop's page ("Open place") or a link in the chat. Its query
 * sits under the trip's key, so live changes refetch it; once the place is
 * gone (deleted, or its creation undone elsewhere) the page says so.
 */
export function PlaceScreen() {
  const { tripId = "", placeId = "" } = useParams();
  const place = useQuery(placeQuery(tripId, placeId));
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [placeId]);

  const gone = place.error instanceof ApiError && place.error.code === "not_found";
  // A place of another trip, through a hand-made link: not this trip's.
  const elsewhere = place.data !== undefined && place.data.tripId !== tripId;

  return (
    <div className="flex flex-col gap-4">
      <BackLink tripId={tripId} fallback={{ to: placesPath(tripId), label: "Places" }} />
      {gone || elsewhere ? (
        <div className="flex flex-col items-start gap-3 py-6">
          <p>This place is not in the trip any more. It was deleted, or a change was undone.</p>
          <Link to={placesPath(tripId)} className={buttonVariants({ variant: "outline" })}>
            Back to Places
          </Link>
        </div>
      ) : place.data ? (
        <PlaceDetail tripId={tripId} place={place.data} />
      ) : (
        <LoadState query={place} what="the place" />
      )}
    </div>
  );
}
