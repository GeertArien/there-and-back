import { routeTotals, type TransportMode } from "@/lib/travel";
import type { ItineraryView } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * What a route adds up to on the road, the same on an Itineraries card and
 * on the itinerary's page: the driving, the crossings on their own row and
 * door to door when there are any, and the longest drive. The words come
 * from lib/travel.ts.
 */
export function RouteTotals({ summary, transportMode }: { summary: ItineraryView["summary"]; transportMode: TransportMode }) {
  const { rows, note, longest } = routeTotals(summary, transportMode);
  if (rows.length === 0 && !longest) return null;
  return (
    <div className="flex flex-col gap-1">
      {rows.length > 0 ? (
        <dl className="flex flex-col gap-0.5 tabular-nums">
          {rows.map((row) => (
            <div key={row.label} className={cn("flex items-baseline justify-between gap-4", row.quiet && "text-muted-foreground")}>
              <dt className="min-w-0">{row.label}</dt>
              <dd className="shrink-0 text-right">{row.figures}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {note ? <p className="text-sm text-muted-foreground">{note}</p> : null}
      {longest ? <p className="pt-1 text-muted-foreground wrap-anywhere">{longest}</p> : null}
    </div>
  );
}
