import { useId, useMemo } from "react";
import { Link } from "react-router";
import { ArrowRight } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { LazyRouteMap } from "@/components/LazyRouteMap";
import { LegLine } from "@/components/itinerary/LegLine";
import { IdeaList } from "@/components/place/IdeaList";
import { SPLIT, SPLIT_ASIDE, SPLIT_MAIN, SPLIT_REST } from "@/lib/layout";
import { pointShape } from "@/lib/route-shape";
import { StarMark } from "@/components/place/Stars";
import { Gallery } from "@/components/pictures/Gallery";
import { nights, shortDate } from "@/lib/format";
import { legPath, placePath, type FromState } from "@/lib/stop-paths";
import { portUseText, type TransportMode } from "@/lib/travel";
import type { ItineraryView, StopView } from "@/lib/types";
import { cn } from "@/lib/utils";
import { BookAheadList } from "./BookAheadList";

const HEADING = "text-sm font-medium tracking-wide text-muted-foreground uppercase";

/**
 * One stop: a place in one itinerary. What belongs to the stop is shown and
 * reached here: where it sits in the itinerary, its nights and dates, the
 * legs arriving and leaving, and what this itinerary has to book ahead. What
 * belongs to the place (its description, ideas and comments, shared by every
 * itinerary that goes there) is shown to read, with "Open place" to the
 * place's page, the one place where it is changed (decision 49).
 */
export function StopDetail({
  tripId,
  itinerary,
  stop,
  transportMode,
  linkState,
}: {
  tripId: string;
  itinerary: ItineraryView;
  stop: StopView;
  transportMode: TransportMode;
  /** Router state for links from this page, so the pages they open can come back here. */
  linkState?: FromState;
}) {
  const ids = { legs: useId(), place: useId(), book: useId() };
  const position = itinerary.stops.findIndex((s) => s.id === stop.id);
  // The stop as a numbered pin, the same number as on the itinerary's map.
  const shape = useMemo(() => {
    const point = pointShape(stop.id, stop.placeName, stop.lat, stop.lon);
    return { ...point, markers: point.markers.map((m) => ({ ...m, kind: "stop" as const, number: position + 1 })) };
  }, [stop.id, stop.placeName, stop.lat, stop.lon, position]);
  const legs = itinerary.summary.legs;
  const arriving = legs.find((l) => l.toStopId === stop.id);
  const leaving = legs.find((l) => l.fromStopId === stop.id);
  const ports = (itinerary.connections ?? []).filter((c) => c.fromPlaceId === stop.placeId || c.toPlaceId === stop.placeId);

  return (
    // Wide: the stop and its place on the left, the map beside them; on a phone the map comes before the place.
    <article className={cn(SPLIT, "gap-8")}>
      <div className={cn(SPLIT_MAIN, "flex flex-col gap-8")}>
        {/* The place's cover; the rest of its pictures are on the place's page. */}
        {stop.image ? <Gallery placeName={stop.placeName} images={[stop.image]} className="-mb-2" /> : null}
        <header className="flex flex-col gap-1">
          <h2 className="flex items-baseline gap-2 font-display text-3xl leading-tight wrap-anywhere">
            {stop.placeName}
            <StarMark stars={stop.stars} className="[&>svg]:size-4" />
          </h2>
          <p className="text-muted-foreground">
            Stop {position + 1} of {itinerary.stops.length} in &ldquo;{itinerary.name}&rdquo; · {nights(stop.nights)}
          </p>
          {stop.arrivalDate ? (
            <p className="text-muted-foreground">
              {shortDate(stop.arrivalDate)}
              {stop.departureDate ? ` to ${shortDate(stop.departureDate)}` : ""}
            </p>
          ) : null}
        </header>

        {arriving || leaving ? (
          <section aria-labelledby={ids.legs} className="flex flex-col gap-1">
            <h3 id={ids.legs} className={HEADING}>
              Getting here and on
            </h3>
            <ul className="flex flex-col divide-y divide-border border-y">
              {[
                arriving ? { leg: arriving, label: `From ${arriving.fromName}` } : null,
                leaving ? { leg: leaving, label: `On to ${leaving.toName}` } : null,
              ]
                .filter((x) => x !== null)
                .map(({ leg, label }) => (
                  <li key={leg.index} className="flex flex-col pt-2">
                    <p className="text-[15px]">{label}</p>
                    <LegLine
                      leg={leg}
                      from={leg.fromName}
                      to={leg.toName}
                      transportMode={transportMode}
                      href={legPath(tripId, itinerary.id, leg.index)}
                      linkState={linkState}
                    />
                  </li>
                ))}
            </ul>
          </section>
        ) : null}
      </div>

      <div className={SPLIT_ASIDE}>
        <LazyRouteMap shape={shape} label={`Map of ${stop.placeName}.`} className="h-48 w-full @3xl:h-96" interactive />
      </div>

      <div className={cn(SPLIT_REST, "flex flex-col gap-8")}>
        <section aria-labelledby={ids.place} className="flex flex-col gap-4">
          <div className="flex flex-col gap-0.5">
            <h3 id={ids.place} className={HEADING}>
              The place
            </h3>
            <p className="text-sm text-muted-foreground">
              Shared by every itinerary that goes to {stop.placeName}; changed on its own page.
            </p>
            {/* A stop at a terminal itself (decision 59): said quietly, once per connection. */}
            {ports.map((c) => (
              <p key={c.id} className="text-sm text-muted-foreground">
                Also the {portUseText({ connectionName: c.name, itineraryName: itinerary.name }, c.mode).replace(/^./, (s) => s.toLowerCase())}.
              </p>
            ))}
          </div>
          <section aria-label="Description">
            {stop.description.trim() ? (
              <p className="font-display text-lg leading-relaxed whitespace-pre-line">{stop.description}</p>
            ) : (
              <p className="text-muted-foreground">No description written down yet.</p>
            )}
          </section>
          <div className="flex flex-col gap-2">
            <h4 className="text-[15px] font-medium">
              Ideas
            </h4>
            <IdeaList tripId={tripId} place={{ id: stop.placeId, name: stop.placeName, ideas: stop.ideas }} readOnly />
          </div>
          <p className="text-[15px] text-muted-foreground">
            {stop.commentsCount === 0
              ? "No comments yet."
              : stop.commentsCount === 1
                ? "1 comment, on the place's page."
                : `${stop.commentsCount} comments, on the place's page.`}
          </p>
          <Link
            to={placePath(tripId, stop.placeId)}
            state={linkState}
            className={cn(buttonVariants({ variant: "outline" }), "self-start")}
          >
            Open place <ArrowRight />
          </Link>
        </section>

        <section aria-labelledby={ids.book} className="flex flex-col gap-3">
          <div className="flex flex-col gap-0.5">
            <h3 id={ids.book} className={HEADING}>
              To book ahead
            </h3>
            <p className="text-sm text-muted-foreground">Everything in &ldquo;{itinerary.name}&rdquo;, stop by stop.</p>
          </div>
          <BookAheadList tripId={tripId} itinerary={itinerary} currentStopId={stop.id} linkState={linkState} />
        </section>
      </div>
    </article>
  );
}
