import { useMemo } from "react";
import { Link } from "react-router";
import { TEXT_LINK } from "@/components/ItineraryCard";
import { ModeIcon } from "@/components/itinerary/ConnectionRow";
import { shortDate } from "@/lib/format";
import { bookAheadEntries } from "@/lib/ideas";
import { legPath, stopPath } from "@/lib/stop-paths";
import { connectionModeLabel } from "@/lib/travel";
import type { ItineraryView } from "@/lib/types";
import { cn } from "@/lib/utils";
import { IdeaLink } from "@/components/place/IdeaLink";

/**
 * "To book ahead": everything in one itinerary flagged to be booked before
 * the trip, grouped by stop in route order, each stop linking to its page;
 * the chosen connections (decision 59) between them where they come in the
 * route, each with its mode, route, date and the operator's link.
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
  const entries = useMemo(() => bookAheadEntries(itinerary), [itinerary]);
  const legOf = useMemo(() => new Map((itinerary.connections ?? []).map((c) => [c.id, c.legIndex])), [itinerary]);
  if (entries.length === 0) {
    return <p className="text-muted-foreground">Nothing in &ldquo;{itinerary.name}&rdquo; is marked to book ahead yet.</p>;
  }
  return (
    <ol aria-label={`To book ahead in ${itinerary.name}`} className="flex flex-col divide-y divide-border border-y">
      {entries.map((entry) => {
        if (entry.kind === "connection") {
          const c = entry.connection;
          const leg = legOf.get(c.connectionId);
          const label = connectionModeLabel(c.mode);
          return (
            <li key={c.connectionId} aria-label={`${label}: ${c.title}`} className="flex flex-col gap-0.5 py-3">
              <h4 className="flex items-center gap-2 text-[15px]">
                <ModeIcon mode={c.mode} className="size-4 shrink-0 text-connection" />
                <span className="min-w-0">
                  <span className="text-muted-foreground">{label} · </span>
                  {leg !== undefined ? (
                    <Link to={legPath(tripId, itinerary.id, leg)} state={linkState} className={cn(TEXT_LINK, "inline-flex min-h-11 items-center")}>
                      {c.title}
                    </Link>
                  ) : (
                    <span className="font-medium wrap-anywhere">{c.title}</span>
                  )}
                </span>
              </h4>
              <p className="text-sm text-muted-foreground wrap-anywhere">
                {c.fromName} → {c.toName}
                {c.departureDate ? ` · ${shortDate(c.departureDate)}` : ""}
              </p>
              {c.link ? <IdeaLink link={c.link} className="text-sm" /> : null}
            </li>
          );
        }
        const group = entry.group;
        return (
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
        );
      })}
    </ol>
  );
}
