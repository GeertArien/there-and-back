import { Sentences } from "@/components/ItineraryCard";
import { distanceKm, duration, nights } from "@/lib/format";
import type { ItineraryView, Violation } from "@/lib/types";

/**
 * What the route adds up to: the nights against the brief's total (counted
 * from what the screen shows, so a tap on the stepper shows here at once),
 * the distance and driving time, the longest leg, and what is wrong with the
 * itinerary as a whole.
 */
export function ItineraryTotals({
  summary,
  nightsShown,
  totalNights,
  transportMode,
  stopCount,
  violations,
}: {
  summary: ItineraryView["summary"];
  nightsShown: number;
  /** The brief's total, null while it has none. */
  totalNights: number | null;
  transportMode: "car" | "bicycle";
  stopCount: number;
  violations: Violation[];
}) {
  const longest = summary.longestLeg ? summary.legs[summary.longestLeg.index] : undefined;
  const shown = violations.filter((v) => !(v.code === "no_stops" && stopCount === 0));
  return (
    <section aria-label="Totals" className="flex flex-col gap-1 border-t pt-4 text-[15px]">
      <p>{totalNights !== null ? `${nightsShown} of ${nights(totalNights)}` : nights(nightsShown)}</p>
      {stopCount > 0 ? (
        <>
          <p className="text-muted-foreground">
            {distanceKm(summary.totalDistanceKm)} · {duration(summary.totalDurationMinutes)}{" "}
            {transportMode === "bicycle" ? "riding" : "driving"}
          </p>
          {longest && summary.longestLeg ? (
            <p className="text-muted-foreground">
              Longest leg: {longest.fromName} to {longest.toName}, {duration(summary.longestLeg.durationMinutes)}
            </p>
          ) : null}
        </>
      ) : null}
      {shown.length > 0 ? (
        <div className="pt-1">
          <Sentences violations={shown} />
        </div>
      ) : null}
    </section>
  );
}
