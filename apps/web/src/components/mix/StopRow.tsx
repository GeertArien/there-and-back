import { Link } from "react-router";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowDown, ArrowRightLeft, ArrowUp, GripVertical, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sentences, TEXT_LINK } from "@/components/ItineraryCard";
import { nights } from "@/lib/format";
import type { Leg, StopView, Violation } from "@/lib/types";
import { cn } from "@/lib/utils";
import { LegLine } from "./LegLine";
import { NightsStepper } from "./NightsStepper";

export interface StopRowActions {
  onStep: (delta: 1 | -1) => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onMoveTo: () => void;
  onEdit: () => void;
  onRemove: () => void;
}

/**
 * One stop in a Mix column: the leg that arrives at it, then a drag handle,
 * the name (opens the stop), the nights stepper and a menu with every move
 * the handle can make, for keyboards, screen readers and small fingers.
 * Only the handle starts a drag, so swiping over the row scrolls the page.
 */
export function StopRow({
  stop,
  index,
  count,
  leg,
  legFrom,
  travel,
  violations,
  nightsValue,
  nightsPending,
  quietLegs,
  canMoveTo,
  href,
  linkState,
  actions,
}: {
  stop: StopView;
  index: number;
  count: number;
  /** The leg arriving here; undefined while the server has not routed it yet. */
  leg: Leg | undefined;
  legFrom: string;
  travel: "Drive" | "Ride";
  violations: Violation[] | undefined;
  nightsValue: number;
  nightsPending: boolean;
  /** A drag is on: legs no longer match the order on screen, so they step back. */
  quietLegs: boolean;
  canMoveTo: boolean;
  href: string;
  linkState: unknown;
  actions: StopRowActions;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: stop.id,
  });

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className="relative flex flex-col"
      aria-label={stop.placeName}
      data-stop-id={stop.id}
    >
      <LegLine leg={leg} from={legFrom} to={stop.placeName} travel={travel} quiet={quietLegs} />
      <div
        className={cn(
          "flex items-start gap-1 rounded-lg",
          // Where the dragged stop will land: an outline of it in the accent colour.
          isDragging && "bg-tint-soft outline-2 outline-tint outline-dashed [&>*]:invisible",
        )}
      >
        <button
          type="button"
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          aria-label={`Drag ${stop.placeName}`}
          className="-ml-2 flex size-11 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
        >
          <GripVertical className="size-5" />
        </button>
        <div className="flex min-w-0 flex-1 flex-col">
          <Link to={href} state={linkState} className={cn(TEXT_LINK, "flex min-h-11 items-center self-start py-2 leading-snug")}>
            {stop.placeName}
          </Link>
          <NightsStepper placeName={stop.placeName} value={nightsValue} pending={nightsPending} onStep={actions.onStep} />
          <Sentences violations={violations} />
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="-mr-2 text-muted-foreground" aria-label={`Actions for ${stop.placeName}`}>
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
            {canMoveTo ? (
              <DropdownMenuItem onSelect={actions.onMoveTo}>
                <ArrowRightLeft /> Move to…
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={actions.onEdit}>
              <Pencil /> Edit name and reason
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onSelect={actions.onRemove}>
              <Trash2 className="text-destructive" /> Remove…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </li>
  );
}

/** What follows the finger while dragging: the stop, lifted. */
export function StopDragPreview({ stop, nightsValue }: { stop: StopView; nightsValue: number }) {
  return (
    <div className="flex cursor-grabbing items-center gap-1 rounded-lg border border-tint/60 bg-card py-1 pr-4 pl-1 shadow-lg">
      <span className="flex size-11 items-center justify-center text-tint">
        <GripVertical className="size-5" />
      </span>
      <span className="min-w-0 flex-1 truncate font-medium">{stop.placeName}</span>
      <span className="shrink-0 text-sm text-muted-foreground">{nights(nightsValue)}</span>
    </div>
  );
}
