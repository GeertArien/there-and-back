import { useId, useMemo, type ReactNode } from "react";
import { Link } from "react-router";
import { Check, Copy, MoreHorizontal, Pencil, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LazyRouteMap } from "@/components/LazyRouteMap";
import { crossingsNote, distanceKm, duration, nights, shortDate } from "@/lib/format";
import { routeShape, type OriginPoint } from "@/lib/route-shape";
import type { ItineraryView, Violation } from "@/lib/types";
import { cn } from "@/lib/utils";
import { placeViolations, violationText } from "@/lib/violations";

export interface ItineraryCardLinks {
  /** The itinerary's own page, where its stops are changed by hand. */
  itinerary: string;
  stop: (stopId: string) => string;
  bookAhead: string;
  /** Router state for the links, so the page they open can come back here. */
  state?: unknown;
  /** The same, for "Edit stops": also opens the page ready to edit. */
  editState?: unknown;
}

export interface ItineraryCardActions {
  onChoose: (chosen: boolean) => void;
  onCopy: () => void;
  onRename: () => void;
  onDelete: () => void;
}

/**
 * One itinerary on the Options page: what it is, where it sleeps and for how
 * long, what the driving adds up to, and what is wrong with it, said in plain
 * sentences next to the stop or leg it concerns. A small still map shows the
 * shape of the route. One itinerary per trip can be chosen.
 */
export function ItineraryCard({
  itinerary,
  origin,
  transportMode,
  busy = false,
  actions,
  links,
}: {
  itinerary: ItineraryView;
  origin: OriginPoint | null;
  transportMode: "car" | "bicycle";
  /** A mutation of this itinerary is running: its actions wait. */
  busy?: boolean;
  actions: ItineraryCardActions;
  /** Where a stop's name and "To book ahead" lead; left out where there is no router (tests). */
  links?: ItineraryCardLinks;
}) {
  const titleId = useId();
  const { summary, stops } = itinerary;
  const shape = useMemo(() => routeShape(itinerary, origin), [itinerary, origin]);
  const placed = useMemo(() => placeViolations(itinerary), [itinerary]);
  const hasOrigin = Boolean(origin && origin.lat !== null && origin.lon !== null);
  const longest = summary.longestLeg ? summary.legs[summary.longestLeg.index] : undefined;
  const travel = transportMode === "bicycle" ? "riding" : "driving";
  // False only when the route is known but its crossings are not.
  const driving = summary.totalDrivingMinutes !== null || summary.totalDurationMinutes === null;
  const crossings = crossingsNote(summary.totalCrossingMinutes, summary.crossingsCount);
  const mapLabel = `Map of the route: ${[
    ...(hasOrigin && origin ? [origin.name] : []),
    ...stops.map((s) => s.placeName),
    ...(hasOrigin && origin ? [origin.name] : []),
  ].join(", ")}.`;

  return (
    <article
      aria-labelledby={titleId}
      className={cn(
        "flex flex-col gap-5 rounded-xl border bg-card p-5",
        itinerary.chosen && "border-tint/70 ring-1 ring-tint/30",
      )}
    >
      <header className="flex items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          {itinerary.chosen ? (
            <p className="flex items-center gap-1.5 text-sm font-medium text-tint">
              <Check className="size-4" aria-hidden />
              Chosen
            </p>
          ) : null}
          <h3 id={titleId} className="font-display text-xl leading-snug wrap-anywhere">
            {links ? (
              // The name opens the itinerary's page, like a stop's name opens the stop's.
              <Link to={links.itinerary} state={links.state} className="rounded-sm underline decoration-border decoration-1 underline-offset-[5px] outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring">
                {itinerary.name}
              </Link>
            ) : (
              itinerary.name
            )}
          </h3>
          {itinerary.theme ? <p className="text-[15px] leading-relaxed text-muted-foreground">{itinerary.theme}</p> : null}
          <p className="text-xs text-muted-foreground">{itinerary.createdBy === "ai" ? "By the AI" : "By a person"}</p>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="-mt-2 -mr-2 text-muted-foreground" aria-label={`Actions for ${itinerary.name}`} disabled={busy}>
              <MoreHorizontal className="size-5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={actions.onCopy}>
              <Copy /> Copy
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={actions.onRename}>
              <Pencil /> Rename
            </DropdownMenuItem>
            {itinerary.chosen ? (
              <DropdownMenuItem onSelect={() => actions.onChoose(false)}>
                <X /> Unchoose
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={actions.onDelete}>
              <Trash2 className="text-destructive" /> Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>

      <LazyRouteMap shape={shape} label={mapLabel} className="h-44 w-full" />

      <section aria-label="Stops" className="flex flex-col">
        <ol className="flex flex-col divide-y divide-border">
          {hasOrigin && origin ? (
            <RouteEnd label={`From ${origin.name}`} date={stops[0]?.arrivalDate ?? null} />
          ) : null}
          {stops.map((stop) => (
            <li key={stop.id} className="flex flex-col gap-1 py-2.5">
              <div className="flex items-baseline justify-between gap-3">
                {links ? (
                  <Link to={links.stop(stop.id)} state={links.state} className={TEXT_LINK}>
                    {stop.placeName}
                  </Link>
                ) : (
                  <span className="min-w-0 font-medium wrap-anywhere">{stop.placeName}</span>
                )}
                <span className="shrink-0 text-sm text-muted-foreground">{nights(stop.nights)}</span>
              </div>
              {stop.arrivalDate ? (
                <p className="text-sm text-muted-foreground">
                  {shortDate(stop.arrivalDate)}
                  {stop.departureDate ? ` to ${shortDate(stop.departureDate)}` : ""}
                </p>
              ) : null}
              <Sentences violations={placed.byStop.get(stop.id)} />
            </li>
          ))}
          {hasOrigin && origin && stops.length > 0 ? (
            <RouteEnd label={`Back to ${origin.name}`} date={summary.endDate}>
              <Sentences violations={placed.home} />
            </RouteEnd>
          ) : null}
        </ol>
        {stops.length === 0 ? <p className="py-2 text-muted-foreground">No stops yet.</p> : null}
      </section>

      {stops.length > 0 ? (
        <section aria-label="Totals" className="flex flex-col gap-1 text-[15px]">
          <p>
            {nights(summary.totalNights)}
            <span className="text-muted-foreground"> · </span>
            {/* Driving without ferries and shuttle trains; while those are
                unknown, the whole route, said as such. */}
            {driving ? distanceKm(summary.totalDrivingDistanceKm) : distanceKm(summary.totalDistanceKm)}
            <span className="text-muted-foreground"> · </span>
            {driving ? `${duration(summary.totalDrivingMinutes)} ${travel}` : `${duration(summary.totalDurationMinutes)} in total`}
          </p>
          {crossings ? <p className="text-muted-foreground">{crossings}</p> : null}
          {longest && summary.longestLeg ? (
            <p className="text-muted-foreground">
              Longest leg: {longest.fromName} to {longest.toName},{" "}
              {summary.longestLeg.drivingMinutes !== null
                ? `${duration(summary.longestLeg.drivingMinutes)} ${travel}`
                : duration(summary.longestLeg.durationMinutes)}
            </p>
          ) : null}
        </section>
      ) : null}

      <Sentences violations={placed.general.filter((v) => !(v.code === "no_stops" && stops.length === 0))} />

      {links ? (
        // Two quiet ways on: the card stays a summary; changing the stops by
        // hand happens on the itinerary's own page.
        <nav aria-label={`More of ${itinerary.name}`} className="-my-2 flex flex-wrap gap-x-6">
          <Link to={links.itinerary} state={links.editState ?? links.state} className={cn(TEXT_LINK, CARD_LINK)}>
            Edit stops
          </Link>
          {summary.bookAhead.length > 0 ? (
            <Link to={links.bookAhead} state={links.state} className={cn(TEXT_LINK, CARD_LINK)}>
              To book ahead
            </Link>
          ) : null}
        </nav>
      ) : null}

      <footer className="flex items-center justify-between gap-3 border-t pt-4">
        {itinerary.chosen ? (
          <>
            <p className="text-sm text-muted-foreground">This is the route you will travel.</p>
            <Button variant="ghost" onClick={() => actions.onChoose(false)} disabled={busy}>
              Unchoose
            </Button>
          </>
        ) : (
          <Button variant="outline" className="w-full" onClick={() => actions.onChoose(true)} disabled={busy}>
            Choose this route
          </Button>
        )}
      </footer>
    </article>
  );
}

function RouteEnd({ label, date, children }: { label: string; date: string | null; children?: ReactNode }) {
  return (
    <li className="flex flex-col gap-1 py-2.5 text-muted-foreground">
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 wrap-anywhere">{label}</span>
        {date ? <span className="shrink-0 text-sm">{shortDate(date)}</span> : null}
      </div>
      {children}
    </li>
  );
}

/** A stop's name that opens its detail: plain text with a quiet underline. */
export const TEXT_LINK =
  "min-w-0 rounded-sm font-medium wrap-anywhere underline decoration-border underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring";

/** The card's quiet links under its totals: plain weight, a full touch target. */
const CARD_LINK = "flex min-h-11 items-center text-[15px] font-normal";

/** Violations as plain sentences; errors in the quiet attention colour. The itinerary's page shows them the same way. */
export function Sentences({ violations }: { violations: Violation[] | undefined }) {
  if (!violations || violations.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1">
      {violations.map((v, i) => (
        <li
          key={`${v.code}-${i}`}
          className={cn("text-sm leading-snug wrap-anywhere", v.severity === "error" ? "text-attention" : "text-muted-foreground")}
        >
          {violationText(v)}
        </li>
      ))}
    </ul>
  );
}
