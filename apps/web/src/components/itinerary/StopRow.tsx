import type { ReactNode } from "react";
import { Link } from "react-router";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowDown, ArrowUp, GripVertical, MapPin, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sentences, TEXT_LINK } from "@/components/ItineraryCard";
import { StarMark } from "@/components/place/Stars";
import { Thumb } from "@/components/pictures/Picture";
import { nights, shortDate, shortRange } from "@/lib/format";
import type { StopView, Violation } from "@/lib/types";
import { cn } from "@/lib/utils";
import type { ViolationContext } from "@/lib/violations";
import { NightsStepper } from "./NightsStepper";

export interface StopRowActions {
  onStep: (delta: 1 | -1) => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onEdit: () => void;
  onRemove: () => void;
}

/**
 * "Sat 3 Jul to Mon 5 Jul", as on the Itineraries card and the stop's page; while
 * editing, where the stepper and menu take room, "3–5 Jul" on one line.
 */
export function stayText(dates: { arrival: string; departure: string } | null, short = false): string | null {
  if (!dates) return null;
  return short ? shortRange(dates.arrival, dates.departure) : `${shortDate(dates.arrival)} to ${shortDate(dates.departure)}`;
}

/**
 * One stop of the itinerary: first a line of the itinerary (the leg that
 * arrives here, the name, the nights, the dates, what is wrong), and only
 * while editing the controls: a handle on the left, the stepper where the
 * nights were, and a menu with every move the handle can make, for
 * keyboards, screen readers and small fingers. Only the handle starts a
 * drag, so swiping over the row scrolls the page.
 */
export function StopRow({
  stop,
  index,
  count,
  leg,
  editing,
  dates,
  violations,
  violationContext,
  nightsValue,
  nightsPending,
  href,
  linkState,
  number = null,
  thumb = null,
  hot = false,
  onHot,
  onShowOnMap,
  actions,
}: {
  stop: StopView;
  index: number;
  count: number;
  /** The leg arriving here (LegLine), or nothing for the first stop without an origin. */
  leg: ReactNode;
  editing: boolean;
  dates: { arrival: string; departure: string } | null;
  violations: Violation[] | undefined;
  /** The itinerary's legs and the transport mode, for the sentences (lib/violations.ts). */
  violationContext?: ViolationContext;
  nightsValue: number;
  nightsPending: boolean;
  href: string;
  linkState: unknown;
  /** Its number on the map, shown while reading; null while the order shown is not the map's. */
  number?: number | null;
  /** The place's picture before its name: shown, an empty square to keep the names in line, or nothing. */
  thumb?: "show" | "room" | null;
  /** Highlighted with its marker on the map. */
  hot?: boolean;
  /** The pointer or focus came onto the row (true) or left it (false). */
  onHot?: (hot: boolean) => void;
  /** Where the map is not beside the list: a quiet button that shows the stop on it. */
  onShowOnMap?: () => void;
  actions: StopRowActions;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: stop.id,
    disabled: !editing,
  });
  const stay = stayText(dates, editing);

  return (
    <li
      style={{ transform: CSS.Translate.toString(transform), transition }}
      // Scrolled to from the map: clear of the sticky header.
      className="relative flex scroll-mt-[calc(var(--trip-header-height)+1rem)] flex-col"
      aria-label={stop.placeName}
      data-stop-id={stop.id}
      data-hot={hot || undefined}
      onMouseEnter={onHot ? () => onHot(true) : undefined}
      onMouseLeave={onHot ? () => onHot(false) : undefined}
      onFocus={onHot ? () => onHot(true) : undefined}
      onBlur={
        onHot
          ? (e) => {
              if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) onHot(false);
            }
          : undefined
      }
    >
      {leg}
      {/* The row, not the whole item, is what is measured: the lifted copy then lies exactly over it, not over the leg above. */}
      <div
        ref={setNodeRef}
        className={cn(
          "flex items-start gap-1 rounded-lg transition-colors",
          // Reading: a little room on both sides for the highlight, taken back so nothing moves.
          !editing && "-mx-2 px-2",
          hot && "bg-tint-soft",
          // Where the dragged stop will land: an outline of it in the accent colour.
          isDragging && "bg-tint-soft outline-2 outline-tint outline-dashed [&>*]:invisible",
        )}
      >
        {!editing && number !== null ? (
          // The stop's number on the map, in the same quiet pin; the name says the rest.
          <span
            aria-hidden
            data-map-number
            className={cn(
              "mt-2.5 mr-1.5 flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold tabular-nums transition-colors",
              hot ? "bg-tint text-background" : "bg-tint/15 text-tint",
            )}
          >
            {number}
          </span>
        ) : null}
        {editing ? (
          <button
            type="button"
            ref={setActivatorNodeRef}
            {...attributes}
            {...listeners}
            aria-label={`Drag ${stop.placeName}`}
            className="-ml-3 flex size-11 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
          >
            <GripVertical className="size-5" />
          </button>
        ) : null}
        {thumb ? <Thumb image={stop.image} placeName={stop.placeName} keepRoom className="mt-1.5 mr-2 size-11" /> : null}
        <div className="flex min-h-11 min-w-0 flex-1 flex-col justify-center gap-0.5 py-1.5">
          <span className="flex min-w-0 items-baseline gap-1.5 self-start">
            <Link to={href} state={linkState} className={cn(TEXT_LINK, "text-[17px] leading-snug")}>
              {stop.placeName}
            </Link>
            <StarMark stars={stop.stars} />
          </span>
          {stay ? <p className="text-sm text-muted-foreground">{stay}</p> : null}
        </div>
        {editing ? (
          <>
            <NightsStepper placeName={stop.placeName} value={nightsValue} pending={nightsPending} onStep={actions.onStep} />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="-mr-3 text-muted-foreground" aria-label={`Actions for ${stop.placeName}`}>
                  <MoreHorizontal className="size-5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem disabled={index === 0} onSelect={actions.onMoveUp}>
                  <ArrowUp /> Move up
                </DropdownMenuItem>
                <DropdownMenuItem disabled={index === count - 1} onSelect={actions.onMoveDown}>
                  <ArrowDown /> Move down
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={actions.onEdit}>
                  <Pencil /> Edit name and description
                </DropdownMenuItem>
                <DropdownMenuItem variant="destructive" onSelect={actions.onRemove}>
                  <Trash2 className="text-destructive" /> Remove…
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        ) : (
          <>
            <p className="shrink-0 py-1.5 text-[15px] leading-[1.625rem] text-muted-foreground tabular-nums">
              {nights(nightsValue)}
            </p>
            {onShowOnMap ? (
              // Only where the map is not beside the list; beside it, hovering or focusing the row does this.
              <Button
                variant="ghost"
                size="icon"
                className="-my-1 -mr-3 text-muted-foreground @3xl:hidden"
                aria-label={`Show ${stop.placeName} on the map`}
                onClick={onShowOnMap}
              >
                <MapPin className="size-4" />
              </Button>
            ) : null}
          </>
        )}
      </div>
      {/* Under the whole row, aligned with the name: a sentence needs the width the controls would take. */}
      {violations && violations.length > 0 ? (
        <div className={cn("pb-1.5", editing && "pl-9", isDragging && "invisible")}>
          <Sentences violations={violations} context={violationContext} />
        </div>
      ) : null}
    </li>
  );
}

/** What follows the finger while dragging: the stop, lifted. */
export function StopDragPreview({ stop, nightsValue, stay }: { stop: StopView; nightsValue: number; stay: string | null }) {
  return (
    <div className="-ml-3 flex cursor-grabbing items-center gap-1 rounded-lg border border-tint/60 bg-card py-1.5 pr-4 shadow-lg">
      <span className="flex size-11 shrink-0 items-center justify-center text-tint">
        <GripVertical className="size-5" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-[17px] leading-snug font-medium">{stop.placeName}</span>
        {stay ? <span className="text-sm text-muted-foreground">{stay}</span> : null}
      </span>
      <span className="shrink-0 text-[15px] text-muted-foreground tabular-nums">{nights(nightsValue)}</span>
    </div>
  );
}
