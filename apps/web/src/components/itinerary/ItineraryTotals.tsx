import { Sentences } from "@/components/ItineraryCard";
import { RouteTotals } from "@/components/RouteTotals";
import { nights } from "@/lib/format";
import type { ItineraryView, Violation } from "@/lib/types";

/**
 * What the route adds up to: the nights against the brief's total (counted
 * from what the screen shows, so a tap on the stepper shows here at once,
 * nights on board included and said); the driving, the crossings, the chosen
 * connections and door to door, and the longest drive, as on
 * the Itineraries card (RouteTotals); and what is wrong with the itinerary
 * as a whole.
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
  const shown = violations.filter((v) => !(v.code === "no_stops" && stopCount === 0));
  return (
    <section aria-label="Totals" className="flex flex-col gap-1 border-t pt-4 text-[15px]">
      <p>
        {totalNights !== null ? `${nightsShown} of ${nights(totalNights)}` : nights(nightsShown)}
        {/* Nights on board a ferry or sleeper count towards the total (decision 58); said, so the stops' nights still add up for the reader. */}
        {summary.nightsOnBoard > 0 ? `, ${summary.nightsOnBoard} of them on board` : null}
      </p>
      {stopCount > 0 ? <RouteTotals summary={summary} transportMode={transportMode} /> : null}
      {shown.length > 0 ? (
        <div className="pt-1">
          <Sentences violations={shown} context={{ legs: summary.legs, mode: transportMode }} />
        </div>
      ) : null}
    </section>
  );
}
