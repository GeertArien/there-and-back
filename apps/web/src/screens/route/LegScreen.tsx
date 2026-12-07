import { useEffect, useMemo } from "react";
import { Link, useLocation, useParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { buttonVariants } from "@/components/ui/button";
import { LazyRouteMap } from "@/components/LazyRouteMap";
import { LoadState } from "@/components/LoadState";
import { Sentences, TEXT_LINK } from "@/components/ItineraryCard";
import { distanceKm, duration } from "@/lib/format";
import { itinerariesQuery } from "@/lib/queries/itineraries";
import { tripQuery } from "@/lib/queries/trips";
import { legShape } from "@/lib/route-shape";
import { itineraryPath, legPath } from "@/lib/stop-paths";
import type { ItineraryView, TripDetail } from "@/lib/types";
import { cn } from "@/lib/utils";
import { tripPath } from "@/lib/views";
import { BackLink } from "@/screens/stop/BackLink";

/**
 * One leg of an itinerary, `…/itineraries/:itineraryId/legs/:legIndex`,
 * opened from its line on the itinerary's page: from where to where, how far
 * and how long, a map of just this leg, and what is wrong with it. For now
 * the leg is one piece; what it consists of (driving, a ferry) comes once
 * the server reports it.
 */
export function LegScreen() {
  const { tripId = "", itineraryId = "", legIndex = "" } = useParams();
  const trip = useQuery(tripQuery(tripId));
  const itineraries = useQuery(itinerariesQuery(tripId));
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [itineraryId, legIndex]);

  if (!trip.data) return <LoadState query={trip} what="the trip" />;
  if (!itineraries.data) return <LoadState query={itineraries} what="the leg" />;
  const itinerary = itineraries.data.find((it) => it.id === itineraryId);
  const index = /^\d+$/.test(legIndex) ? Number(legIndex) : -1;

  return (
    <div className="flex flex-col gap-3">
      <BackLink
        tripId={tripId}
        fallback={itinerary ? { to: itineraryPath(tripId, itinerary.id), label: itinerary.name } : undefined}
      />
      {itinerary && itinerary.summary.legs[index] ? (
        <LegDetail key={`${itinerary.id}-${index}`} tripId={tripId} trip={trip.data} itinerary={itinerary} index={index} />
      ) : (
        <div className="flex flex-col items-start gap-3 py-6">
          <p>This leg is not in the itinerary any more. Its stops changed, or the itinerary was deleted.</p>
          <Link
            to={itinerary ? itineraryPath(tripId, itinerary.id) : tripPath(tripId, "route", "options")}
            className={buttonVariants({ variant: "outline" })}
          >
            {itinerary ? "Back to the itinerary" : "Back to Options"}
          </Link>
        </div>
      )}
    </div>
  );
}

function LegDetail({ tripId, trip, itinerary, index }: { tripId: string; trip: TripDetail; itinerary: ItineraryView; index: number }) {
  const location = useLocation();
  const leg = itinerary.summary.legs[index]!;
  const count = itinerary.summary.legs.length;
  const shape = useMemo(() => legShape(itinerary, trip.origin, index), [itinerary, trip.origin, index]);
  const violations = itinerary.violations.filter((v) => v.legIndex === index);
  const travel = trip.transportMode === "bicycle" ? "riding" : "driving";
  const known = leg.durationMinutes !== null || leg.distanceKm !== null;
  // Moving between legs keeps the way back to where the first one was opened from.
  const step = (to: number) => ({ to: legPath(tripId, itinerary.id, to), state: location.state, replace: true });

  return (
    <article className="flex flex-col gap-7">
      <header className="flex flex-col gap-1.5">
        <p className="text-sm text-muted-foreground">
          Leg {index + 1} of {count} in &ldquo;{itinerary.name}&rdquo;
        </p>
        <h2 className="font-display text-3xl leading-tight wrap-anywhere">
          {leg.fromName} to {leg.toName}
        </h2>
        <p className="text-lg tabular-nums">
          {known ? (
            <>
              {duration(leg.durationMinutes)} {travel}
              <span className="text-muted-foreground"> · </span>
              {distanceKm(leg.distanceKm)}
            </>
          ) : (
            <span className="text-muted-foreground">No route known.</span>
          )}
        </p>
        <Sentences violations={violations} />
      </header>

      {shape ? (
        <LazyRouteMap shape={shape} label={`Map of the leg from ${leg.fromName} to ${leg.toName}.`} className="h-72 w-full" />
      ) : null}

      <nav aria-label="Other legs" className="flex justify-between gap-4 border-t pt-2">
        {index > 0 ? (
          <Link {...step(index - 1)} className={cn(TEXT_LINK, "flex min-h-11 items-center font-normal")}>
            Previous leg
          </Link>
        ) : (
          <span />
        )}
        {index < count - 1 ? (
          <Link {...step(index + 1)} className={cn(TEXT_LINK, "flex min-h-11 items-center font-normal")}>
            Next leg
          </Link>
        ) : null}
      </nav>
    </article>
  );
}
