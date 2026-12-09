import { useEffect, useMemo } from "react";
import { Link, useLocation, useParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { buttonVariants } from "@/components/ui/button";
import { LazyRouteMap } from "@/components/LazyRouteMap";
import { LoadState } from "@/components/LoadState";
import { Sentences, TEXT_LINK } from "@/components/ItineraryCard";
import { itinerariesQuery } from "@/lib/queries/itineraries";
import { tripQuery } from "@/lib/queries/trips";
import { legShape } from "@/lib/route-shape";
import { itinerariesPath, itineraryPath, legPath } from "@/lib/stop-paths";
import { connectionModeLabel, enteredDuration, legLimit, legParts, straightLineKm, travelWord, type LegParts } from "@/lib/travel";
import type { ConnectionView, ItineraryView, TripDetail } from "@/lib/types";
import { nights, shortDate } from "@/lib/format";
import { ModeIcon } from "@/components/itinerary/ConnectionRow";
import { IdeaLink } from "@/components/place/IdeaLink";
import { ASIDE_MAP_HEIGHT, SPLIT, SPLIT_ASIDE, SPLIT_MAIN, SPLIT_REST } from "@/lib/layout";
import { cn } from "@/lib/utils";
import { BackLink } from "@/screens/stop/BackLink";

/**
 * One leg of an itinerary, `…/itineraries/:itineraryId/legs/:legIndex`,
 * opened from its line on the itinerary's page or a stop's page: from where
 * to where, what it consists of (driving, each ferry or car shuttle train,
 * door to door), how it compares with the brief's limit on driving, a map of
 * its two ends, and the legs before and after it.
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
            to={itinerary ? itineraryPath(tripId, itinerary.id) : itinerariesPath(tripId)}
            className={buttonVariants({ variant: "outline" })}
          >
            {itinerary ? "Back to the itinerary" : "Back to Itineraries"}
          </Link>
        </div>
      )}
    </div>
  );
}

function LegDetail({ tripId, trip, itinerary, index }: { tripId: string; trip: TripDetail; itinerary: ItineraryView; index: number }) {
  const location = useLocation();
  const leg = itinerary.summary.legs[index]!;
  const legs = itinerary.summary.legs;
  const shape = useMemo(() => legShape(itinerary, trip.origin, index), [itinerary, trip.origin, index]);
  const parts = legParts(leg);
  // Measured per travel day (decision 58): a leg that shares its day with others is said with them.
  const limit = legLimit(leg, trip.maxDriveHoursPerLeg, trip.transportMode, itinerary.summary.drivingDays);
  const connection = leg.type === "connection" ? itinerary.connections.find((c) => c.id === leg.connection?.connectionId) : undefined;
  // The limit has its own sentence below the breakdown; the rest is said as elsewhere.
  const violations = itinerary.violations.filter(
    (v) => (v.legIndex === index || (connection !== undefined && v.connectionId === connection.id)) && v.code !== "leg_too_long",
  );
  // Moving between legs keeps the way back to where the first one was opened from.
  const step = (to: number) => ({ to: legPath(tripId, itinerary.id, to), state: location.state, replace: true });
  const prev = legs[index - 1];
  const next = legs[index + 1];

  return (
    <article className="flex flex-col gap-7">
      <header className="flex flex-col gap-1.5">
        <p className="text-sm text-muted-foreground">
          Leg {index + 1} of {legs.length} in &ldquo;{itinerary.name}&rdquo;
        </p>
        <h2 className="font-display text-3xl leading-tight wrap-anywhere">
          {leg.fromName} to {leg.toName}
        </h2>
      </header>

      {/* Wide: the breakdown and the other legs on the left, the map beside them. */}
      <div className={SPLIT}>
        <section aria-label="What the leg consists of" className={cn(SPLIT_MAIN, "flex flex-col gap-3")}>
          {connection ? <ConnectionBreakdown connection={connection} /> : <Breakdown parts={parts} word={travelWord(trip.transportMode)} />}
          {limit ? <p className={cn("text-[15px] leading-snug", limit.over ? "text-attention" : "text-muted-foreground")}>{limit.text}</p> : null}
          <Sentences violations={violations} context={{ legs, mode: trip.transportMode }} />
        </section>

        {shape ? (
          <div className={SPLIT_ASIDE}>
            <LazyRouteMap
              shape={shape}
              label={`Map of the leg from ${leg.fromName} to ${leg.toName}.`}
              className={cn("h-64 w-full", ASIDE_MAP_HEIGHT)}
              interactive
              labels
            />
          </div>
        ) : null}

        <nav aria-label="Other legs" className={cn(SPLIT_REST, "grid grid-cols-2 gap-4 border-t pt-2")}>
          {prev ? (
            <Link {...step(index - 1)} className={cn(TEXT_LINK, "flex min-h-11 flex-col justify-center py-1 font-normal no-underline")}>
              <span className="underline decoration-border underline-offset-4">Previous leg</span>
              <span className="text-sm text-muted-foreground">
                {prev.fromName} to {prev.toName}
              </span>
            </Link>
          ) : (
            <span />
          )}
          {next ? (
            <Link
              {...step(index + 1)}
              className={cn(TEXT_LINK, "flex min-h-11 flex-col items-end justify-center py-1 text-right font-normal no-underline")}
            >
              <span className="underline decoration-border underline-offset-4">Next leg</span>
              <span className="text-sm text-muted-foreground">
                {next.fromName} to {next.toName}
              </span>
            </Link>
          ) : null}
        </nav>
      </div>
    </article>
  );
}

/**
 * A chosen connection's leg (decision 58): what it is and its figures, each
 * said for what it is: the duration as entered from the timetable, the
 * distance as a straight line, never driving.
 */
function ConnectionBreakdown({ connection: c }: { connection: ConnectionView }) {
  const row = "flex items-baseline justify-between gap-4 py-2.5";
  const when =
    c.departureDate && c.arrivalDate
      ? c.departureDate === c.arrivalDate
        ? shortDate(c.departureDate)
        : `${shortDate(c.departureDate)} to ${shortDate(c.arrivalDate)}`
      : null;
  return (
    <div className="flex flex-col gap-2">
      <p className="flex items-center gap-2 text-[17px]">
        <ModeIcon mode={c.mode} className="size-5 shrink-0 text-connection" />
        <span>
          {connectionModeLabel(c.mode)} · <span className="wrap-anywhere">{c.name}</span>
        </span>
      </p>
      <dl className="flex flex-col divide-y divide-border border-y text-[17px]">
        <div className={row}>
          <dt>Duration</dt>
          <dd className="text-right tabular-nums">{enteredDuration(c.durationMinutes)}</dd>
        </div>
        <div className={row}>
          <dt>Distance</dt>
          <dd className="text-right tabular-nums">{straightLineKm(c.distanceKm)}</dd>
        </div>
        {c.nightsOnBoard > 0 ? (
          <div className={row}>
            <dt>On board</dt>
            <dd className="text-right tabular-nums">{nights(c.nightsOnBoard)}</dd>
          </div>
        ) : null}
        {when ? (
          <div className={row}>
            <dt>{c.departureDate === c.arrivalDate ? "Date" : "Dates"}</dt>
            <dd className="text-right">{when}</dd>
          </div>
        ) : null}
      </dl>
      <p className="text-sm text-muted-foreground">
        The duration was entered from the operator&rsquo;s timetable; the distance is only the straight line between the two ends.
        {c.carriesCar ? " The car goes along." : " The car does not go along: the drives to and from it are still driving."}
      </p>
      {c.link ? <IdeaLink link={c.link} /> : null}
      {c.note.trim() ? <p className="text-[15px] whitespace-pre-line">{c.note}</p> : null}
    </div>
  );
}

/**
 * The leg as a small table: driving, each crossing in route order, and door
 * to door as the sum. While the crossings are unknown only door to door, and
 * a sentence why; without a route, a sentence.
 */
function Breakdown({ parts, word }: { parts: LegParts; word: "driving" | "riding" }) {
  if (parts.state === "unrouted") return <p className="text-muted-foreground">No route is known between these two places.</p>;
  const row = "flex items-baseline justify-between gap-4 py-2.5";
  const figures = (f: { time: string; distance: string }) => (
    <dd className="shrink-0 text-right tabular-nums">
      {f.time}
      <span className="text-muted-foreground"> · </span>
      {f.distance}
    </dd>
  );
  return (
    <div className="flex flex-col gap-2">
      <dl className="flex flex-col divide-y divide-border border-y text-[17px]">
        {parts.state === "split" ? (
          <>
            <div className={row}>
              <dt>{word === "riding" ? "Riding" : "Driving"}</dt>
              {figures(parts.driving)}
            </div>
            {parts.crossings.map((c, i) => (
              <div key={i} className={row}>
                <dt className="flex min-w-0 flex-col">
                  <span>{c.label}</span>
                  {c.name ? <span className="text-sm text-muted-foreground wrap-anywhere">{c.name}</span> : null}
                </dt>
                {figures(c)}
              </div>
            ))}
          </>
        ) : null}
        <div className={cn(row, parts.state === "split" && parts.crossings.length > 0 ? "font-medium" : "text-muted-foreground")}>
          <dt>Door to door</dt>
          {figures(parts.total)}
        </div>
      </dl>
      {parts.state === "unknown" ? (
        <p className="text-sm text-muted-foreground">
          The routing service did not say whether part of this leg is a ferry or car shuttle train, so the split is not known.
        </p>
      ) : parts.crossings.length === 0 ? (
        <p className="text-sm text-muted-foreground">No ferry or car shuttle train on this leg.</p>
      ) : null}
    </div>
  );
}
