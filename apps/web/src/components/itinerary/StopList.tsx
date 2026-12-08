import { useMemo, useState, type ReactNode } from "react";
import {
  closestCenter,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type DragStartEvent,
  type Modifier,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { Sentences } from "@/components/ItineraryCard";
import { shortDate } from "@/lib/format";
import { applyMove, dropMove, legBetween, stayDates, stepMove, type StopMove } from "@/lib/reorder";
import type { OriginPoint } from "@/lib/route-shape";
import type { ItineraryView, StopView, Violation } from "@/lib/types";
import { cn } from "@/lib/utils";
import type { ViolationContext } from "@/lib/violations";
import { LegLine } from "./LegLine";
import { StopDragPreview, StopRow, stayText } from "./StopRow";

export interface StopListProps {
  itineraryName: string;
  /** The stops in the order shown: the server's, or a local one while a move is on its way. */
  stops: StopView[];
  /** Every itinerary of the trip as the server has it, to find each leg's figures. */
  itineraries: Pick<ItineraryView, "summary">[];
  origin: OriginPoint | null;
  startDate: string | null;
  transportMode: "car" | "bicycle";
  editing: boolean;
  /** Violations by stop and of the drive home; null while the order shown is not the server's (they would be stale). */
  violations: { byStop: Map<string, Violation[]>; home: Violation[] } | null;
  /** The itinerary's legs and the transport mode, for the sentences (lib/violations.ts). */
  violationContext?: ViolationContext;
  nightsOf: (stop: StopView) => { value: number; pending: boolean };
  stopHref: (stopId: string) => string;
  /** The page of the leg between two points (null = the origin); undefined where the server has no such leg (yet). */
  legHref?: (fromStopId: string | null, toStopId: string | null) => string | undefined;
  linkState: unknown;
  /** The stop highlighted here and on the map next to the list (the pointer or focus is on it in one of them). */
  hotStopId?: string | null;
  onHotStop?: (stopId: string | null) => void;
  /** "Show on map" for a stop, where the map is not beside the list (a phone). */
  onShowOnMap?: (stopId: string) => void;
  onStep: (stop: StopView, delta: 1 | -1) => void;
  /** A move to show at once (the order after it) and send. */
  onMove: (move: StopMove, order: string[]) => void;
  onEdit: (stop: StopView) => void;
  onRemove: (stop: StopView) => void;
}

/** A drag in progress: the stops and legs as they were when it started. */
interface DragState {
  activeId: string;
  stops: StopView[];
  itineraries: Pick<ItineraryView, "summary">[];
}

const SCREEN_READER_INSTRUCTIONS =
  "To pick up a stop, press space or enter on its handle. Use the up and down arrow keys to move it. " +
  "Press space or enter again to drop it there, or escape to cancel.";

/** The lifted stop follows the finger up and down only; the list is one column. */
const verticalOnly: Modifier = ({ transform }) => ({ ...transform, x: 0 });

/**
 * The stops of one itinerary as one list in route order: from the origin,
 * each stop with the leg that arrives at it, back to the origin. Read-only
 * until `editing`; then each stop has a handle (touch, mouse, keyboard), a
 * nights stepper and a menu.
 *
 * What it shows is the order it is given, except while a stop is dragged:
 * then the stops and legs as they were when the drag started, so a live
 * refetch cannot pull the list away from under the finger.
 */
export function StopList(props: StopListProps) {
  const { editing, origin, transportMode, nightsOf, onMove } = props;
  const [drag, setDrag] = useState<DragState | null>(null);
  const stops = drag ? drag.stops : props.stops;
  const legsFrom = drag ? drag.itineraries : props.itineraries;
  const ids = useMemo(() => stops.map((s) => s.id), [stops]);
  const nightsShown = stops.map((s) => nightsOf(s).value);
  const dates = stayDates(props.startDate, nightsShown);
  const hasOrigin = Boolean(origin && origin.lat !== null && origin.lon !== null);
  const originName = origin?.name ?? "";
  const last = stops[stops.length - 1];
  const endDate = dates[dates.length - 1]?.departure ?? null;

  const sensors = useSensors(
    // A few pixels before a drag starts, so a click on the handle stays a click. Touch
    // needs no long press: the handle is touch-action: none, the rest of the row scrolls.
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const onDragStart = ({ active }: DragStartEvent) =>
    setDrag({ activeId: String(active.id), stops: props.stops, itineraries: props.itineraries });
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    const current = drag;
    setDrag(null);
    if (!current) return;
    const order = current.stops.map((s) => s.id);
    const move = dropMove(order, String(active.id), over ? String(over.id) : null);
    if (move) onMove(move, applyMove(order, move));
  };
  const step = (stopId: string, delta: -1 | 1) => {
    const order = props.stops.map((s) => s.id);
    const move = stepMove(order, stopId, delta);
    if (move) onMove(move, applyMove(order, move));
  };

  const nameOf = (id: UniqueIdentifier) => stops.find((s) => s.id === String(id))?.placeName ?? "The stop";
  const slot = (id: UniqueIdentifier | undefined) => (id === undefined ? 0 : ids.indexOf(String(id)) + 1);
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${nameOf(active.id)}, stop ${slot(active.id)} of ${ids.length}.`,
    onDragOver: ({ active, over }) =>
      over ? `${nameOf(active.id)} is now at stop ${slot(over.id)} of ${ids.length}.` : `${nameOf(active.id)} is not over the list.`,
    onDragEnd: ({ active, over }) =>
      over ? `${nameOf(active.id)} dropped at stop ${slot(over.id)} of ${ids.length}.` : `${nameOf(active.id)} put back.`,
    onDragCancel: ({ active }) => `${nameOf(active.id)} put back where it was.`,
  };

  const activeStop = drag ? stops.find((s) => s.id === drag.activeId) : undefined;
  // Legs no longer match the order on screen while a stop is held: they step back.
  const leg = (fromId: string | null, fromName: string, to: StopView | null) => (
    <LegLine
      leg={legBetween(legsFrom, fromId, to?.id ?? null)}
      from={fromName}
      to={to?.placeName ?? originName}
      transportMode={transportMode}
      quiet={drag !== null}
      editing={editing}
      // A link while reading only; while editing the line is just a figure.
      href={editing || drag ? undefined : props.legHref?.(fromId, to?.id ?? null)}
      linkState={props.linkState}
    />
  );

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      autoScroll={{ threshold: { x: 0, y: 0.2 }, acceleration: 10 }}
      accessibility={{ announcements, screenReaderInstructions: { draggable: SCREEN_READER_INSTRUCTIONS } }}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragCancel={() => setDrag(null)}
    >
      {/* While editing, a press that misses a handle must not start selecting text. */}
      <div className={cn("flex flex-col", editing && "select-none")}>
        {hasOrigin ? <RouteEnd label={`From ${originName}`} date={dates[0]?.arrival ?? null} editing={editing} /> : null}
        <SortableContext items={ids} strategy={verticalListSortingStrategy}>
          <ol aria-label={`Stops of ${props.itineraryName}`} className="flex flex-col">
            {stops.map((stop, index) => {
              const prev = index === 0 ? null : stops[index - 1]!;
              const n = nightsOf(stop);
              return (
                <StopRow
                  key={stop.id}
                  stop={stop}
                  index={index}
                  count={stops.length}
                  // Without an origin the first stop has no leg arriving.
                  leg={prev === null && !hasOrigin ? null : leg(prev?.id ?? null, prev?.placeName ?? originName, stop)}
                  editing={editing}
                  dates={dates[index] ?? null}
                  violations={props.violations?.byStop.get(stop.id)}
                  violationContext={props.violationContext}
                  nightsValue={n.value}
                  nightsPending={n.pending}
                  href={props.stopHref(stop.id)}
                  linkState={props.linkState}
                  // The map's numbers are the server's order; while a stop is held or a move is on its way they would not match.
                  number={drag === null && props.violations !== null ? index + 1 : null}
                  // While reading: the place's picture, the room kept when only some stops have one.
                  thumb={editing || !stops.some((s) => s.image) ? null : stop.image ? "show" : "room"}
                  hot={!editing && props.hotStopId === stop.id}
                  onHot={props.onHotStop ? (on) => props.onHotStop?.(on ? stop.id : null) : undefined}
                  onShowOnMap={props.onShowOnMap && !editing ? () => props.onShowOnMap?.(stop.id) : undefined}
                  actions={{
                    onStep: (delta) => props.onStep(stop, delta),
                    onMoveUp: () => step(stop.id, -1),
                    onMoveDown: () => step(stop.id, 1),
                    onEdit: () => props.onEdit(stop),
                    onRemove: () => props.onRemove(stop),
                  }}
                />
              );
            })}
          </ol>
        </SortableContext>
        {stops.length === 0 ? <p className="py-3 text-muted-foreground">No stops yet.</p> : null}
        {hasOrigin && last ? (
          <>
            {leg(last.id, last.placeName, null)}
            <RouteEnd label={`Back to ${originName}`} date={endDate} editing={editing}>
              <Sentences violations={props.violations?.home} context={props.violationContext} />
            </RouteEnd>
          </>
        ) : null}
      </div>
      <DragOverlay modifiers={[verticalOnly]}>
        {activeStop ? (
          <StopDragPreview
            stop={activeStop}
            nightsValue={nightsOf(activeStop).value}
            stay={stayText(dates[ids.indexOf(activeStop.id)] ?? null, true)}
          />
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

/** "From Antwerp" and "Back to Antwerp": quiet, with the day you leave and the day you are home. */
function RouteEnd({
  label,
  date,
  editing,
  children,
}: {
  label: string;
  date: string | null;
  editing: boolean;
  children?: ReactNode;
}) {
  return (
    <div className={cn("flex flex-col gap-0.5 py-1.5 text-muted-foreground", editing && "pl-9")}>
      <div className="flex min-h-7 items-baseline justify-between gap-3">
        <span className="min-w-0 wrap-anywhere">{label}</span>
        {date ? <span className="shrink-0 text-sm">{shortDate(date)}</span> : null}
      </div>
      {children}
    </div>
  );
}
