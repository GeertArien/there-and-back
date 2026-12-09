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
import { applyMove, dropMove, stepMove, type ItemMove } from "@/lib/reorder";
import type { OriginPoint } from "@/lib/route-shape";
import { itemDates, routeRows, type LegSlot, type RouteItem } from "@/lib/sequence";
import { connectionModeLabel } from "@/lib/travel";
import type { ConnectionView, ItineraryView, Leg, StopView, Violation } from "@/lib/types";
import { cn } from "@/lib/utils";
import type { ViolationContext } from "@/lib/violations";
import { ConnectionDragPreview, ConnectionRow } from "./ConnectionRow";
import { LegLine } from "./LegLine";
import { StopDragPreview, StopRow, stayText } from "./StopRow";

export interface StopListProps {
  itineraryName: string;
  /** The stops and connections in the order shown: the server's, or a local one while a move is on its way. */
  items: RouteItem[];
  /** The itinerary's own legs, only while the order shown is the server's (then each leg has its page); null otherwise. */
  serverLegs: readonly Leg[] | null;
  /** Every itinerary of the trip as the server has it, to find each leg's figures in a local order. */
  itineraries: Pick<ItineraryView, "summary">[];
  origin: OriginPoint | null;
  startDate: string | null;
  transportMode: "car" | "bicycle";
  editing: boolean;
  /** Violations by stop and connection and of the drive home; null while the order shown is not the server's (they would be stale). */
  violations: { byStop: Map<string, Violation[]>; byConnection?: Map<string, Violation[]>; home: Violation[] } | null;
  /** The itinerary's legs and the transport mode, for the sentences (lib/violations.ts). */
  violationContext?: ViolationContext;
  nightsOf: (stop: StopView) => { value: number; pending: boolean };
  stopHref: (stopId: string) => string;
  /** The page of a leg by its index in the server's summary. */
  legHref?: (legIndex: number) => string;
  linkState: unknown;
  /** The stop or connection highlighted here and on the map next to the list (the pointer or focus is on it in one of them). */
  hotStopId?: string | null;
  onHotStop?: (id: string | null) => void;
  /** "Show on map" for a stop or connection, where the map is not beside the list (a phone). */
  onShowOnMap?: (id: string) => void;
  onStep: (stop: StopView, delta: 1 | -1) => void;
  /** A move to show at once (the order after it) and send; its position counts stops and connections together. */
  onMove: (move: ItemMove, order: string[]) => void;
  onEdit: (stop: StopView) => void;
  onRemove: (stop: StopView) => void;
  onEditConnection?: (connection: ConnectionView) => void;
  onRemoveConnection?: (connection: ConnectionView) => void;
}

/** A drag in progress: the items and legs as they were when it started. */
interface DragState {
  activeId: string;
  items: RouteItem[];
  serverLegs: readonly Leg[] | null;
  itineraries: Pick<ItineraryView, "summary">[];
}

const SCREEN_READER_INSTRUCTIONS =
  "To pick up a stop, press space or enter on its handle. Use the up and down arrow keys to move it. " +
  "Press space or enter again to drop it there, or escape to cancel.";

/** The lifted stop follows the finger up and down only; the list is one column. */
const verticalOnly: Modifier = ({ transform }) => ({ ...transform, x: 0 });

const itemName = (item: RouteItem) =>
  item.type === "stop" ? item.stop.placeName : `${connectionModeLabel(item.connection.mode)} ${item.connection.name}`;

/**
 * The stops and chosen connections of one itinerary as one list in route
 * order: from the origin, each stop with the leg that arrives at it, each
 * connection as its own row with the drive to its departure point above it,
 * back to the origin. Read-only until `editing`; then each row has a handle
 * (touch, mouse, keyboard) and a menu, and each stop a nights stepper.
 * Stops and connections move among each other: a position counts both.
 *
 * What it shows is the order it is given, except while an item is dragged:
 * then the items and legs as they were when the drag started, so a live
 * refetch cannot pull the list away from under the finger.
 */
export function StopList(props: StopListProps) {
  const { editing, origin, transportMode, nightsOf, onMove } = props;
  const [drag, setDrag] = useState<DragState | null>(null);
  const items = drag ? drag.items : props.items;
  const legSources = drag ? drag.itineraries : props.itineraries;
  const serverLegs = drag ? drag.serverLegs : props.serverLegs;
  const ids = useMemo(() => items.map((i) => i.id), [items]);
  const stopIds = items.filter((i) => i.type === "stop").map((i) => i.id);
  const hasConnections = items.some((i) => i.type === "connection");
  const dates = itemDates(props.startDate, items, (s) => nightsOf(s).value);
  const hasOrigin = Boolean(origin && origin.lat !== null && origin.lon !== null);
  const originName = origin?.name ?? "";
  const endDate = dates[dates.length - 1]?.departure ?? null;
  const { rows, home } = routeRows(items, origin, { server: serverLegs ?? undefined, legSources });

  const sensors = useSensors(
    // A few pixels before a drag starts, so a click on the handle stays a click. Touch
    // needs no long press: the handle is touch-action: none, the rest of the row scrolls.
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const onDragStart = ({ active }: DragStartEvent) =>
    setDrag({ activeId: String(active.id), items: props.items, serverLegs: props.serverLegs, itineraries: props.itineraries });
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    const current = drag;
    setDrag(null);
    if (!current) return;
    const order = current.items.map((i) => i.id);
    const move = dropMove(order, String(active.id), over ? String(over.id) : null);
    if (move) onMove(move, applyMove(order, move));
  };
  const step = (id: string, delta: -1 | 1) => {
    const order = props.items.map((i) => i.id);
    const move = stepMove(order, id, delta);
    if (move) onMove(move, applyMove(order, move));
  };

  const nameOf = (id: UniqueIdentifier) => {
    const item = items.find((i) => i.id === String(id));
    return item ? itemName(item) : "The stop";
  };
  // Without connections the slots are stops, as they always were; with them, places in the route.
  const what = hasConnections ? "place" : "stop";
  const slot = (id: UniqueIdentifier | undefined) => (id === undefined ? 0 : ids.indexOf(String(id)) + 1);
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${nameOf(active.id)}, ${what} ${slot(active.id)} of ${ids.length}.`,
    onDragOver: ({ active, over }) =>
      over ? `${nameOf(active.id)} is now at ${what} ${slot(over.id)} of ${ids.length}.` : `${nameOf(active.id)} is not over the list.`,
    onDragEnd: ({ active, over }) =>
      over ? `${nameOf(active.id)} dropped at ${what} ${slot(over.id)} of ${ids.length}.` : `${nameOf(active.id)} put back.`,
    onDragCancel: ({ active }) => `${nameOf(active.id)} put back where it was.`,
  };

  const activeItem = drag ? items.find((i) => i.id === drag.activeId) : undefined;
  // Legs no longer match the order on screen while an item is held: they step back.
  const leg = (slot: LegSlot | null) =>
    slot ? (
      <LegLine
        leg={slot.leg}
        from={slot.fromName}
        to={slot.toName}
        transportMode={transportMode}
        quiet={drag !== null}
        editing={editing}
        // A link while reading only; while editing the line is just a figure.
        href={editing || drag || slot.index === null ? undefined : props.legHref?.(slot.index)}
        linkState={props.linkState}
      />
    ) : null;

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
            {rows.map((row, index) => {
              const item = row.item;
              if (item.type === "connection") {
                const c = item.connection;
                return (
                  <ConnectionRow
                    key={c.id}
                    connection={c}
                    index={index}
                    count={items.length}
                    leg={leg(row.arriving)}
                    editing={editing}
                    dates={dates[index] ?? null}
                    violations={props.violations?.byConnection?.get(c.id)}
                    violationContext={props.violationContext}
                    href={editing || drag || !row.own || row.own.index === null ? undefined : props.legHref?.(row.own.index)}
                    linkState={props.linkState}
                    hot={!editing && props.hotStopId === c.id}
                    onHot={props.onHotStop ? (on) => props.onHotStop?.(on ? c.id : null) : undefined}
                    onShowOnMap={props.onShowOnMap && !editing ? () => props.onShowOnMap?.(c.id) : undefined}
                    actions={{
                      onMoveUp: () => step(c.id, -1),
                      onMoveDown: () => step(c.id, 1),
                      onEdit: () => props.onEditConnection?.(c),
                      onRemove: () => props.onRemoveConnection?.(c),
                    }}
                  />
                );
              }
              const stop = item.stop;
              const n = nightsOf(stop);
              const stopNumber = stopIds.indexOf(stop.id) + 1;
              return (
                <StopRow
                  key={stop.id}
                  stop={stop}
                  index={index}
                  count={items.length}
                  // Without an origin the first stop has no leg arriving.
                  leg={leg(row.arriving)}
                  editing={editing}
                  dates={dates[index] ?? null}
                  violations={props.violations?.byStop.get(stop.id)}
                  violationContext={props.violationContext}
                  nightsValue={n.value}
                  nightsPending={n.pending}
                  href={props.stopHref(stop.id)}
                  linkState={props.linkState}
                  // The map's numbers are the server's order; while a stop is held or a move is on its way they would not match.
                  number={drag === null && props.violations !== null ? stopNumber : null}
                  // While reading: the place's picture, the room kept when only some stops have one.
                  thumb={editing || !items.some((i) => i.type === "stop" && i.stop.image) ? null : stop.image ? "show" : "room"}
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
        {stopIds.length === 0 ? <p className="py-3 text-muted-foreground">No stops yet.</p> : null}
        {hasOrigin && items.length > 0 ? (
          <>
            {leg(home)}
            <RouteEnd label={`Back to ${originName}`} date={endDate} editing={editing}>
              <Sentences violations={props.violations?.home} context={props.violationContext} />
            </RouteEnd>
          </>
        ) : null}
      </div>
      <DragOverlay modifiers={[verticalOnly]}>
        {activeItem?.type === "stop" ? (
          <StopDragPreview
            stop={activeItem.stop}
            nightsValue={nightsOf(activeItem.stop).value}
            stay={stayText(dates[ids.indexOf(activeItem.id)] ?? null, true)}
          />
        ) : activeItem?.type === "connection" ? (
          <ConnectionDragPreview connection={activeItem.connection} />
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
