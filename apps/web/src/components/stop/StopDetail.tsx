import { useId, useMemo, useState } from "react";
import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LazyRouteMap } from "@/components/LazyRouteMap";
import { nights, shortDate } from "@/lib/format";
import type { RouteShape } from "@/lib/route-shape";
import type { ItineraryView, StopView } from "@/lib/types";
import { BookAheadList } from "./BookAheadList";
import { EditStopSheet } from "./EditStopSheet";
import { IdeaList } from "./IdeaList";

/** A still map of one place. */
function placeShape(stop: StopView): RouteShape {
  const at: [number, number] = [stop.lat, stop.lon];
  return { markers: [{ kind: "stop", name: stop.placeName, at }], lines: [], bounds: [at, at] };
}

/**
 * One stop: where, in which itinerary, for how long (and when, once the trip
 * has a start date), the place's description, a small map, its ideas, and below them everything
 * in this itinerary that has to be booked ahead.
 */
export function StopDetail({
  tripId,
  itinerary,
  stop,
  linkState,
}: {
  tripId: string;
  itinerary: ItineraryView;
  stop: StopView;
  linkState?: unknown;
}) {
  const ideasId = useId();
  const bookId = useId();
  const [editing, setEditing] = useState(false);
  const shape = useMemo(() => placeShape(stop), [stop]);

  return (
    <article className="flex flex-col gap-8">
      <header className="flex flex-col gap-1">
        <h2 className="font-display text-3xl leading-tight wrap-anywhere">{stop.placeName}</h2>
        <p className="text-muted-foreground">
          In &ldquo;{itinerary.name}&rdquo; · {nights(stop.nights)}
        </p>
        {stop.arrivalDate ? (
          <p className="text-muted-foreground">
            {shortDate(stop.arrivalDate)}
            {stop.departureDate ? ` to ${shortDate(stop.departureDate)}` : ""}
          </p>
        ) : null}
      </header>

      <section aria-label="Description" className="flex flex-col gap-2">
        {stop.description.trim() ? (
          <p className="font-display text-lg leading-relaxed whitespace-pre-line">{stop.description}</p>
        ) : (
          <p className="text-muted-foreground">No description written down yet.</p>
        )}
        <Button variant="ghost" className="-ml-3 self-start text-muted-foreground" onClick={() => setEditing(true)}>
          <Pencil /> Edit name and description
        </Button>
      </section>

      <LazyRouteMap shape={shape} label={`Map of ${stop.placeName}.`} className="h-40 w-full" />

      <section aria-labelledby={ideasId} className="flex flex-col gap-3">
        <h3 id={ideasId} className="text-sm font-medium tracking-wide text-muted-foreground uppercase">
          Ideas
        </h3>
        <IdeaList tripId={tripId} stop={stop} />
      </section>

      <section aria-labelledby={bookId} className="flex flex-col gap-3">
        <div className="flex flex-col gap-0.5">
          <h3 id={bookId} className="text-sm font-medium tracking-wide text-muted-foreground uppercase">
            To book ahead
          </h3>
          <p className="text-sm text-muted-foreground">Everything in &ldquo;{itinerary.name}&rdquo;, stop by stop.</p>
        </div>
        <BookAheadList tripId={tripId} itinerary={itinerary} currentStopId={stop.id} linkState={linkState} />
      </section>

      <EditStopSheet open={editing} onOpenChange={setEditing} tripId={tripId} stop={stop} />
    </article>
  );
}
