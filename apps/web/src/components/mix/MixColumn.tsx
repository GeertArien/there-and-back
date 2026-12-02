import { useId, useMemo } from "react";
import { Link } from "react-router";
import { useDroppable } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { Copy, MoreHorizontal, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Sentences, TEXT_LINK } from "@/components/ItineraryCard";
import { distanceKm, duration, nights } from "@/lib/format";
import { columnDropId, legBetween } from "@/lib/mix";
import type { OriginPoint } from "@/lib/route-shape";
import type { ItineraryView, StopView } from "@/lib/types";
import { cn } from "@/lib/utils";
import { placeViolations } from "@/lib/violations";
import { LegLine } from "./LegLine";
import { StopRow, type StopRowActions } from "./StopRow";

export interface MixColumnProps {
  itinerary: ItineraryView;
  /** The stops in the order shown: the server's, or a local one while a move is on its way. */
  stops: StopView[];
  /** Every itinerary as the server has it, to find each leg's figures. */
  all: ItineraryView[];
  origin: OriginPoint | null;
  transportMode: "car" | "bicycle";
  /** The brief's total, to say the nights against. */
  totalNights: number | null;
  /** A stop is being dragged (anywhere). */
  dragging: boolean;
  /** The dragged stop is over this column, and came from another one. */
  dropTarget: boolean;
  canMoveTo: boolean;
  nightsOf: (stop: StopView) => { value: number; pending: boolean };
  stopHref: (stopId: string) => string;
  bookAheadHref: string;
  linkState: unknown;
  stopActions: (stop: StopView, index: number) => StopRowActions;
  onAdd: () => void;
  onCopy: () => void;
}

/**
 * One itinerary in Mix: a compact list of its stops with the legs between
 * them (from the origin and back), what the route adds up to, and what is
 * wrong with it, said next to the stop or leg it concerns.
 */
export function MixColumn({
  itinerary,
  stops,
  all,
  origin,
  transportMode,
  totalNights,
  dragging,
  dropTarget,
  canMoveTo,
  nightsOf,
  stopHref,
  bookAheadHref,
  linkState,
  stopActions,
  onAdd,
  onCopy,
}: MixColumnProps) {
  const titleId = useId();
  const { setNodeRef } = useDroppable({ id: columnDropId(itinerary.id) });
  const placed = useMemo(() => placeViolations(itinerary), [itinerary]);
  const hasOrigin = Boolean(origin && origin.lat !== null && origin.lon !== null);
  const originName = origin?.name ?? "";
  const travel = transportMode === "bicycle" ? "Ride" : "Drive";
  const { summary } = itinerary;
  const ids = useMemo(() => stops.map((s) => s.id), [stops]);
  const last = stops[stops.length - 1];
  const homeLeg = hasOrigin && last ? legBetween(all, last.id, null) : undefined;
  const sameOrder = ids.join() === itinerary.stops.map((s) => s.id).join();

  return (
    <section
      aria-labelledby={titleId}
      className={cn(
        // relative: keeps the screen-reader-only text inside the strip's clipping.
        "relative flex w-[82%] max-w-[22rem] shrink-0 snap-start flex-col gap-3 rounded-xl border bg-card px-4 pt-3 pb-4 transition-shadow",
        dropTarget && "ring-2 ring-tint/50",
      )}
    >
      <header className="flex items-start gap-1">
        <h3 id={titleId} className="min-w-0 flex-1 pt-2 font-display text-lg leading-snug break-words">
          {itinerary.name}
        </h3>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="-mr-2 text-muted-foreground" aria-label={`Actions for ${itinerary.name}`}>
              <MoreHorizontal className="size-5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={onCopy}>
              <Copy /> Copy
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>

      <div ref={setNodeRef} className="flex flex-col">
        {hasOrigin ? <p className="pl-2 text-sm text-muted-foreground">From {originName}</p> : null}
        <SortableContext id={itinerary.id} items={ids} strategy={verticalListSortingStrategy}>
          <ol aria-label={`Stops of ${itinerary.name}`} className="flex flex-col">
            {stops.map((stop, index) => {
              const prev = index === 0 ? null : stops[index - 1]!.id;
              const n = nightsOf(stop);
              return (
                <StopRow
                  key={stop.id}
                  stop={stop}
                  index={index}
                  count={stops.length}
                  leg={prev === null && !hasOrigin ? undefined : legBetween(all, prev, stop.id)}
                  legFrom={prev === null ? originName : stops[index - 1]!.placeName}
                  travel={travel}
                  // Without an origin the first stop has no leg arriving: no line at all.
                  quietLegs={dragging || (prev === null && !hasOrigin)}
                  violations={sameOrder ? placed.byStop.get(stop.id) : undefined}
                  nightsValue={n.value}
                  nightsPending={n.pending}
                  canMoveTo={canMoveTo}
                  href={stopHref(stop.id)}
                  linkState={linkState}
                  actions={stopActions(stop, index)}
                />
              );
            })}
          </ol>
        </SortableContext>
        {stops.length === 0 ? (
          <p className="rounded-lg border border-dashed px-3 py-4 text-sm text-muted-foreground">
            No stops. Drag one here, or add one.
          </p>
        ) : null}
        {hasOrigin && last ? (
          <>
            <LegLine leg={homeLeg} from={last.placeName} to={originName} travel={travel} quiet={dragging} />
            <p className="pl-2 text-sm text-muted-foreground">Back to {originName}</p>
            {sameOrder ? <Sentences violations={placed.home} /> : null}
          </>
        ) : null}
      </div>

      <Button variant="ghost" className="-ml-3 self-start text-muted-foreground" onClick={onAdd}>
        <Plus /> Add a stop
      </Button>

      <section aria-label={`Totals of ${itinerary.name}`} className="flex flex-col gap-1 border-t pt-3 text-[15px]">
        <p>
          {totalNights !== null ? `${summary.totalNights} of ${nights(totalNights)}` : nights(summary.totalNights)}
        </p>
        {stops.length > 0 ? (
          <p className="text-muted-foreground">
            {distanceKm(summary.totalDistanceKm)} · {duration(summary.totalDurationMinutes)}{" "}
            {transportMode === "bicycle" ? "riding" : "driving"}
          </p>
        ) : null}
        <Sentences violations={placed.general.filter((v) => !(v.code === "no_stops" && stops.length === 0))} />
      </section>

      {summary.bookAhead.length > 0 ? (
        <Link to={bookAheadHref} state={linkState} className={cn(TEXT_LINK, "-my-2 flex min-h-11 items-center self-start font-normal")}>
          To book ahead
        </Link>
      ) : null}
    </section>
  );
}
