import { useMemo } from "react";
import { Link } from "react-router";
import { TEXT_LINK } from "@/components/ItineraryCard";
import { groupBookAhead } from "@/lib/ideas";
import { stopPath } from "@/lib/stop-paths";
import type { ItineraryView } from "@/lib/types";
import { cn } from "@/lib/utils";
import { IdeaLink } from "@/components/place/IdeaLink";

/**
 * "To book ahead": everything in one itinerary flagged to be booked before
 * the trip, grouped by stop in route order, each stop linking to its page.
 */
export function BookAheadList({
  tripId,
  itinerary,
  currentStopId,
  linkState,
}: {
  tripId: string;
  itinerary: ItineraryView;
  /** The stop whose page this is shown on, if any. */
  currentStopId?: string;
  linkState?: unknown;
}) {
  const groups = useMemo(() => groupBookAhead(itinerary), [itinerary]);
  if (groups.length === 0) {
    return <p className="text-muted-foreground">Nothing in &ldquo;{itinerary.name}&rdquo; is marked to book ahead yet.</p>;
  }
  return (
    <ol aria-label={`To book ahead in ${itinerary.name}`} className="flex flex-col divide-y divide-border border-y">
      {groups.map((group) => (
        <li key={group.stopId} className="flex flex-col gap-1 py-3">
          <h4 className="text-[15px]">
            {group.stopId === currentStopId ? (
              <span className="inline-flex min-h-11 items-center font-medium">
                {group.placeName}
                <span className="ml-1.5 font-normal text-muted-foreground">(this stop)</span>
              </span>
            ) : (
              <Link
                to={stopPath(tripId, group.stopId)}
                state={linkState}
                className={cn(TEXT_LINK, "inline-flex min-h-11 items-center")}
              >
                {group.placeName}
              </Link>
            )}
          </h4>
          <ul className="flex flex-col">
            {group.items.map((item) => (
              <li key={item.ideaId} className="flex min-h-11 flex-wrap items-center gap-x-2">
                <span>{item.title}</span>
                {item.link ? <IdeaLink link={item.link} className="text-sm" /> : null}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ol>
  );
}
