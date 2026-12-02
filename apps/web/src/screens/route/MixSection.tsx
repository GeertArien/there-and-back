import { useParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { LoadState } from "@/components/LoadState";
import { MixBoard } from "@/components/mix/MixBoard";
import { itinerariesQuery } from "@/lib/queries/itineraries";
import { tripQuery } from "@/lib/queries/trips";

/**
 * Mix: moving stops within and between itineraries, changing nights, and
 * adding, editing or removing stops, with the legs, totals and violations of
 * every itinerary updated after each change (components/mix/MixBoard.tsx).
 */
export function MixSection() {
  const { tripId = "" } = useParams();
  const trip = useQuery(tripQuery(tripId));
  const itineraries = useQuery(itinerariesQuery(tripId));

  if (!trip.data) return <LoadState query={trip} what="the trip" />;
  if (!itineraries.data) return <LoadState query={itineraries} what="the itineraries" />;

  return (
    <section aria-labelledby="mix-heading" className="flex flex-col gap-6">
      {/* The segmented control above already says where we are. */}
      <h2 id="mix-heading" className="sr-only">
        Mix
      </h2>
      {itineraries.data.length === 0 ? (
        <p className="text-muted-foreground">
          No itineraries yet. The assistant can work out a few options from the brief.
        </p>
      ) : (
        <MixBoard key={tripId} tripId={tripId} trip={trip.data} itineraries={itineraries.data} />
      )}
    </section>
  );
}
