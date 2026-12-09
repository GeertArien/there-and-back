import type { ReactNode } from "react";
import { Link } from "react-router";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowDown, ArrowUp, Bus, GripVertical, MapPin, MoreHorizontal, Pencil, Plane, Route, Ship, TrainFront, TrainFrontTunnel, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sentences, TEXT_LINK } from "@/components/ItineraryCard";
import { IdeaLink } from "@/components/place/IdeaLink";
import { shortDate, shortRange } from "@/lib/format";
import { connectionModeLabel, enteredDuration, nightsOnBoardText } from "@/lib/travel";
import type { ConnectionMode, ConnectionView, Violation } from "@/lib/types";
import { cn } from "@/lib/utils";
import type { ViolationContext } from "@/lib/violations";

const ICONS: Record<ConnectionMode, typeof Ship> = {
  ferry: Ship,
  car_train: TrainFrontTunnel,
  flight: Plane,
  train: TrainFront,
  coach: Bus,
  other: Route,
};

/** The mode's icon: a ship, a train in a tunnel, a plane, a train, a coach. */
export function ModeIcon({ mode, className }: { mode: ConnectionMode; className?: string }) {
  const Icon = ICONS[mode] ?? Route;
  return <Icon className={className} aria-hidden />;
}

export interface ConnectionRowActions {
  onMoveUp: () => void;
  onMoveDown: () => void;
  onEdit: () => void;
  onRemove: () => void;
}

/**
 * "Sat 26 Jun", or "Sat 26 Jun to Sun 27 Jun" when it arrives on another
 * day; while editing, where the handle and menu take room, "26–27 Jun".
 */
export function connectionDates(dates: { arrival: string; departure: string } | null, short = false): string | null {
  if (!dates) return null;
  if (dates.arrival === dates.departure) return shortDate(dates.arrival);
  return short ? shortRange(dates.arrival, dates.departure) : `${shortDate(dates.arrival)} to ${shortDate(dates.departure)}`;
}

/**
 * A chosen connection in the itinerary's sequence (decision 58): its own
 * row between the stops, set apart from them (no number, no nights, an icon
 * in a quiet band), with the road leg to its departure point above it like
 * any leg. It says the mode, the name, from → to, the entered duration, the
 * nights on board, the dates and the operator's link; the name opens the
 * connection's leg page. While editing it has a handle and a menu, like a
 * stop, but no stepper: its nights on board are changed with Edit.
 */
export function ConnectionRow({
  connection,
  index,
  count,
  leg,
  editing,
  dates,
  violations,
  violationContext,
  href,
  linkState,
  hot = false,
  onHot,
  onShowOnMap,
  actions,
}: {
  connection: ConnectionView;
  index: number;
  count: number;
  /** The road leg to its departure point (LegLine), or nothing. */
  leg: ReactNode;
  editing: boolean;
  /** Departure (`arrival` of the item) and arrival (`departure`), worked out in the browser like a stop's. */
  dates: { arrival: string; departure: string } | null;
  violations: Violation[] | undefined;
  violationContext?: ViolationContext;
  /** Its leg's page, while reading and the order is the server's. */
  href?: string;
  linkState: unknown;
  hot?: boolean;
  onHot?: (hot: boolean) => void;
  onShowOnMap?: () => void;
  actions: ConnectionRowActions;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: connection.id,
    disabled: !editing,
  });
  const label = connectionModeLabel(connection.mode);
  const when = connectionDates(dates, editing);
  const facts = [enteredDuration(connection.durationMinutes), nightsOnBoardText(connection.nightsOnBoard)].filter(Boolean).join(" · ");

  return (
    <li
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className="relative flex scroll-mt-[calc(var(--trip-header-height)+1rem)] flex-col"
      aria-label={`${label}: ${connection.name}`}
      data-connection-id={connection.id}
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
      <div
        ref={setNodeRef}
        className={cn(
          // A quiet band with a rule on the left: travelling, not staying.
          "flex items-start gap-1 rounded-lg border-l-2 border-connection/60 bg-muted/50 transition-colors",
          !editing && "-mx-2 pr-2 pl-1.5",
          // Its handle in line with the stops' handles.
          editing && "-ml-3",
          hot && "bg-tint-soft",
          isDragging && "bg-tint-soft outline-2 outline-tint outline-dashed [&>*]:invisible",
        )}
      >
        {editing ? (
          <button
            type="button"
            ref={setActivatorNodeRef}
            {...attributes}
            {...listeners}
            aria-label={`Drag ${label.toLowerCase()} ${connection.name}`}
            className="flex size-11 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
          >
            <GripVertical className="size-5" />
          </button>
        ) : null}
        <span className={cn("mt-2.5 flex size-5 shrink-0 items-center justify-center text-connection", !editing && "mr-1.5")}>
          <ModeIcon mode={connection.mode} className="size-4.5" />
        </span>
        <div className="flex min-h-11 min-w-0 flex-1 flex-col justify-center gap-0.5 py-1.5 pl-1">
          <p className="min-w-0 text-[15px] leading-snug">
            <span className="text-muted-foreground">{label} · </span>
            {href ? (
              <Link to={href} state={linkState} className={cn(TEXT_LINK, "font-normal")}>
                {connection.name}
              </Link>
            ) : (
              <span className="wrap-anywhere">{connection.name}</span>
            )}
          </p>
          <p className="text-sm text-muted-foreground wrap-anywhere">
            {connection.fromName} → {connection.toName}
          </p>
          <p className="text-sm text-muted-foreground tabular-nums">{facts}</p>
          {when || (!editing && connection.link) ? (
            <p className="flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
              {when ? <span>{when}</span> : null}
              {!editing && connection.link ? <IdeaLink link={connection.link} className="text-sm" /> : null}
            </p>
          ) : null}
        </div>
        {editing ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="-mr-1 text-muted-foreground" aria-label={`Actions for ${connection.name}`}>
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
                <Pencil /> Edit connection
              </DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onSelect={actions.onRemove}>
                <Trash2 className="text-destructive" /> Remove…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : onShowOnMap ? (
          <Button
            variant="ghost"
            size="icon"
            className="-mr-1 text-muted-foreground @3xl:hidden"
            aria-label={`Show ${connection.name} on the map`}
            onClick={onShowOnMap}
          >
            <MapPin className="size-4" />
          </Button>
        ) : null}
      </div>
      {violations && violations.length > 0 ? (
        <div className={cn("pt-1 pb-1.5", editing && "pl-9", isDragging && "invisible")}>
          <Sentences violations={violations} context={violationContext} />
        </div>
      ) : null}
    </li>
  );
}

/** What follows the finger while a connection is dragged. */
export function ConnectionDragPreview({ connection }: { connection: ConnectionView }) {
  return (
    <div className="-ml-3 flex cursor-grabbing items-center gap-1 rounded-lg border border-tint/60 bg-card py-1.5 pr-4 shadow-lg">
      <span className="flex size-11 shrink-0 items-center justify-center text-tint">
        <GripVertical className="size-5" />
      </span>
      <ModeIcon mode={connection.mode} className="size-4.5 shrink-0 text-connection" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 pl-1.5">
        <span className="truncate text-[15px] leading-snug">{connection.name}</span>
        <span className="truncate text-sm text-muted-foreground">
          {connection.fromName} → {connection.toName}
        </span>
      </span>
    </div>
  );
}
