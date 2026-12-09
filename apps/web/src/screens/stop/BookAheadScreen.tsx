import { useEffect } from "react";
import { Link, useLocation, useParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { buttonVariants } from "@/components/ui/button";
import { LoadState } from "@/components/LoadState";
import { BookAheadList } from "@/components/stop/BookAheadList";
import { itinerariesQuery } from "@/lib/queries/itineraries";
import { backTarget, type FromState } from "@/lib/stop-paths";
import { BackLink } from "./BackLink";

/** One itinerary's "To book ahead" list as its own small page. */
export function BookAheadScreen() {
  const { tripId = "", itineraryId = "" } = useParams();
  const location = useLocation();
  const itineraries = useQuery(itinerariesQuery(tripId));
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [itineraryId]);

  if (!itineraries.data) return <LoadState query={itineraries} what="the itinerary" />;
  const itinerary = itineraries.data.find((it) => it.id === itineraryId);
  const linkState: FromState = { from: location.pathname };

  return (
    <div className="flex w-full max-w-2xl flex-col gap-4">
      <BackLink tripId={tripId} />
      {itinerary ? (
        <section aria-labelledby="book-ahead-heading" className="flex flex-col gap-4">
          <header className="flex flex-col gap-1">
            <h2 id="book-ahead-heading" className="font-display text-3xl leading-tight">
              To book ahead
            </h2>
            <p className="text-muted-foreground">
              In &ldquo;{itinerary.name}&rdquo;, stop by stop{itinerary.connections.length > 0 ? ", with the connections to book" : ""}.
            </p>
          </header>
          <BookAheadList tripId={tripId} itinerary={itinerary} linkState={linkState} />
        </section>
      ) : (
        <div className="flex flex-col items-start gap-3 py-6">
          <p>This itinerary does not exist any more.</p>
          <Link to={backTarget(tripId, location.state).to} className={buttonVariants({ variant: "outline" })}>
            Back to the route
          </Link>
        </div>
      )}
    </div>
  );
}
