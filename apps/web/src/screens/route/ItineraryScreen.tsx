import { useEffect } from "react";
import { Link, useParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { buttonVariants } from "@/components/ui/button";
import { ItineraryPage } from "@/components/itinerary/ItineraryPage";
import { LoadState } from "@/components/LoadState";
import { itinerariesQuery } from "@/lib/queries/itineraries";
import { tripQuery } from "@/lib/queries/trips";
import { itinerariesPath } from "@/lib/stop-paths";
import { BackLink } from "@/screens/stop/BackLink";

/**
 * An itinerary's own page, `/trips/:tripId/route/itineraries/:itineraryId`,
 * reached from its card on Itineraries. Read from the trip's itineraries (the query
 * Itineraries uses), so it follows live changes; once the itinerary is gone
 * (deleted, or its creation undone elsewhere) the page says so.
 */
export function ItineraryScreen() {
  const { tripId = "", itineraryId = "" } = useParams();
  const trip = useQuery(tripQuery(tripId));
  const itineraries = useQuery(itinerariesQuery(tripId));
  // A new page starts at its top, not where the list it came from was scrolled to.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [itineraryId]);

  if (!trip.data) return <LoadState query={trip} what="the trip" />;
  if (!itineraries.data) return <LoadState query={itineraries} what="the itinerary" />;
  const itinerary = itineraries.data.find((it) => it.id === itineraryId);

  return (
    <div className="flex flex-col gap-3">
      <BackLink tripId={tripId} />
      {itinerary ? (
        <ItineraryPage
          key={itinerary.id}
          tripId={tripId}
          trip={trip.data}
          itinerary={itinerary}
          itineraries={itineraries.data}
        />
      ) : (
        <div className="flex flex-col items-start gap-3 py-6">
          <p>This itinerary does not exist any more. It was deleted, or a change was undone.</p>
          <Link to={itinerariesPath(tripId)} className={buttonVariants({ variant: "outline" })}>
            Back to Itineraries
          </Link>
        </div>
      )}
    </div>
  );
}
