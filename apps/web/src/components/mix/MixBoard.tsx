import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useLocation, useSearchParams } from "react-router";
import { MutationObserver, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  closestCenter,
  DndContext,
  DragOverlay,
  getFirstCollision,
  KeyboardSensor,
  MeasuringStrategy,
  PointerSensor,
  pointerWithin,
  rectIntersection,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import { Check } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { PromptDialog } from "@/components/PromptDialog";
import { AddStopSheet } from "@/components/stop/AddStopSheet";
import { EditStopSheet } from "@/components/stop/EditStopSheet";
import {
  applyMove,
  columnOf,
  columnOfDropId,
  columnsOf,
  dropMove,
  moveAcross,
  moveWithin,
  overlay,
  stepMove,
  stopsById,
  type Columns,
  type StopMove,
} from "@/lib/mix";
import { NightsBatcher } from "@/lib/nights-batcher";
import { copyMutation } from "@/lib/queries/itineraries";
import { moveStopMutation, removeStopMutation, stopNightsMutation } from "@/lib/queries/stops";
import { bookAheadPath, stopPath, type FromState } from "@/lib/stop-paths";
import type { ItineraryView, StopView, TripDetail } from "@/lib/types";
import { cn } from "@/lib/utils";
import { MixColumn } from "./MixColumn";
import { MoveToDialog } from "./MoveToDialog";
import { StopDragPreview } from "./StopRow";

/** A drag in progress: the order it started from, the order now, and the data as it was then. */
interface DragState {
  activeId: string;
  start: Columns;
  columns: Columns;
  itineraries: ItineraryView[];
  stops: Map<string, StopView>;
}

type Dialog =
  | { kind: "edit" | "remove" | "move-to"; stopId: string }
  | { kind: "add" | "copy"; itineraryId: string }
  | null;

const SCREEN_READER_INSTRUCTIONS =
  "To pick up a stop, press space or enter on its handle. Use the up and down arrow keys to move it within its itinerary, " +
  "and left and right to move it to the itinerary beside it. Press space or enter again to drop it there, or escape to cancel.";

/**
 * Mix: the itineraries as columns side by side, scrolled sideways with snap
 * points; each column is a little narrower than the screen so the next one
 * peeks in. Stops are dragged by their handle (touch, mouse, keyboard) within
 * and between columns; dragging near the edge scrolls the strip. Every move
 * can also be made from the stop's menu.
 *
 * What the screen shows is the server's data, except while a stop is dragged
 * (the order of the drag, over the data as it was when the drag started, so
 * a live refetch cannot pull the list away from under the finger) and while
 * a move is on its way (the dropped order, laid over the latest data). When
 * the move is answered and refetched, or fails, the server's order is shown
 * again.
 */
export function MixBoard({ tripId, trip, itineraries }: { tripId: string; trip: TripDetail; itineraries: ItineraryView[] }) {
  const client = useQueryClient();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const linkState: FromState = { from: `${location.pathname}${location.search}` };

  const move = useMutation(moveStopMutation);
  const remove = useMutation(removeStopMutation);
  const copy = useMutation(copyMutation);

  // Nights: taps counted here, sent once they pause.
  const [batcher] = useState(
    () =>
      new NightsBatcher({
        send: (stopId, nights, placeName) =>
          new MutationObserver(client, stopNightsMutation).mutate({ tripId, stopId, placeName, nights }),
      }),
  );
  useSyncExternalStore(batcher.subscribe, batcher.getVersion);
  useEffect(() => () => batcher.dispose(), [batcher]);

  // The order shown.
  const [drag, setDrag] = useState<DragState | null>(null);
  const [pending, setPending] = useState<Columns | null>(null);
  const inFlight = useRef(0);
  const lastOver = useRef<UniqueIdentifier | null>(null);
  const server = useMemo(() => columnsOf(itineraries), [itineraries]);
  const liveStops = useMemo(() => stopsById(itineraries), [itineraries]);
  const data = drag ? drag.itineraries : itineraries;
  const display = drag ? drag.columns : pending ? overlay(server, pending) : server;
  const stopOf = (id: string) => (drag ? drag.stops.get(id) : liveStops.get(id));

  // Which itineraries are shown: all but those hidden (kept in the URL, so a reload keeps it).
  const hidden = new Set((params.get("hide") ?? "").split(",").filter(Boolean));
  const shown = data.filter((it) => !hidden.has(it.id));
  const toggle = (id: string) => {
    const next = new Set(hidden);
    if (next.has(id)) next.delete(id);
    else if (shown.length > 1) next.add(id);
    setParams(
      (p) => {
        const out = new URLSearchParams(p);
        if (next.size) out.set("hide", [...next].join(","));
        else out.delete("hide");
        return out;
      },
      { replace: true },
    );
  };

  const [dialog, setDialog] = useState<Dialog>(null);
  const [open, setOpen] = useState(false);
  const show = (d: NonNullable<Dialog>) => {
    setDialog(d);
    setOpen(true);
  };
  const close = (next: boolean) => {
    if (!next) setOpen(false);
  };

  /** Shows the move at once, sends it, and lets the server's answer replace it. */
  const commit = (m: StopMove, local: Columns) => {
    const stop = stopOf(m.stopId) ?? liveStops.get(m.stopId);
    const target = itineraries.find((it) => it.id === m.toItineraryId);
    if (!stop || !target) return;
    const across = m.fromItineraryId !== m.toItineraryId;
    setPending(local);
    inFlight.current += 1;
    move
      .mutateAsync({
        tripId,
        stopId: m.stopId,
        placeName: stop.placeName,
        position: m.position,
        ...(across ? { toItineraryId: target.id, toItineraryName: target.name } : {}),
      })
      .catch(() => {
        // The error is a toast; the server's order comes back below.
      })
      .finally(() => {
        inFlight.current -= 1;
        if (inFlight.current === 0) setPending(null);
      });
  };
  const moveBy = (stopId: string, delta: -1 | 1) => {
    const m = stepMove(display, stopId, delta);
    if (m) commit(m, applyMove(display, m));
  };

  // Dragging.
  const sensors = useSensors(
    // A few pixels before a drag starts, so a click on the handle stays a click. Touch
    // needs no long press: the handle is touch-action: none, the rest of the row scrolls.
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  // Over a column: the nearest of its stops, so dropping between two stops lands there.
  const collision: CollisionDetection = (args) => {
    const pointer = pointerWithin(args);
    const hits = pointer.length > 0 ? pointer : rectIntersection(args);
    let overId = getFirstCollision(hits, "id");
    if (overId != null) {
      const column = columnOfDropId(String(overId));
      const ids = column ? display[column] : undefined;
      if (ids && ids.length > 0) {
        const inside = args.droppableContainers.filter((c) => ids.includes(String(c.id)));
        overId = closestCenter({ ...args, droppableContainers: inside })[0]?.id ?? overId;
      }
      lastOver.current = overId;
      return [{ id: overId }];
    }
    return lastOver.current != null ? [{ id: lastOver.current }] : [];
  };

  const onDragStart = ({ active }: DragStartEvent) => {
    lastOver.current = null;
    setDrag({
      activeId: String(active.id),
      start: display,
      columns: display,
      itineraries,
      stops: liveStops,
    });
  };
  const onDragOver = ({ active, over }: DragOverEvent) => {
    if (!over) return;
    const rect = active.rect.current.translated;
    const below = rect ? rect.top > over.rect.top + over.rect.height / 2 : false;
    setDrag((d) => {
      if (!d) return d;
      const columns = moveAcross(d.columns, String(active.id), String(over.id), below);
      return columns === d.columns ? d : { ...d, columns };
    });
  };
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    const current = drag;
    setDrag(null);
    lastOver.current = null;
    if (!current || !over) return;
    const id = String(active.id);
    const columns = moveWithin(current.columns, id, String(over.id));
    const m = dropMove(current.start, columns, id);
    if (m) commit(m, columns);
  };

  const nameOf = (id: UniqueIdentifier) => stopOf(String(id))?.placeName ?? "The stop";
  const whereIs = (id: string, columns: Columns) => {
    const column = columnOf(columns, id);
    const it = data.find((i) => i.id === column);
    if (!column || !it) return "";
    return `stop ${columns[column]!.indexOf(id) + 1} of ${columns[column]!.length} in ${it.name}`;
  };
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${nameOf(active.id)}, ${whereIs(String(active.id), display)}.`,
    onDragOver: ({ active, over }) =>
      over ? `${nameOf(active.id)} is now ${whereIs(String(active.id), display)}.` : `${nameOf(active.id)} is not over an itinerary.`,
    onDragEnd: ({ active, over }) =>
      over ? `${nameOf(active.id)} dropped, ${whereIs(String(active.id), display)}.` : `${nameOf(active.id)} put back.`,
    onDragCancel: ({ active }) => `${nameOf(active.id)} put back where it was.`,
  };

  const activeStop = drag ? stopOf(drag.activeId) : undefined;
  const overColumn = drag ? columnOf(drag.columns, drag.activeId) : null;
  const startColumn = drag ? columnOf(drag.start, drag.activeId) : null;

  const dialogStop = dialog && "stopId" in dialog ? (liveStops.get(dialog.stopId) ?? null) : null;
  const dialogItinerary = dialog && "itineraryId" in dialog ? (itineraries.find((i) => i.id === dialog.itineraryId) ?? null) : null;
  const moveToFrom = dialogStop ? columnOf(display, dialogStop.id) : null;

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">
        Drag a stop by its handle, within an itinerary or to another one; its menu has the same moves.
      </p>

      {itineraries.length > 2 ? (
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1.5 text-sm text-muted-foreground">Shown</legend>
          <div className="-ml-3 flex flex-wrap gap-x-1">
            {itineraries.map((it) => {
              const on = !hidden.has(it.id);
              return (
                <button
                  key={it.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggle(it.id)}
                  disabled={on && shown.length <= 1}
                  className={cn(
                    "flex h-11 items-center gap-1.5 rounded-md px-3 text-[15px] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-100",
                    on ? "text-foreground" : "text-muted-foreground",
                  )}
                >
                  <Check className={cn("size-4", on ? "text-tint" : "invisible")} aria-hidden />
                  {it.name}
                </button>
              );
            })}
          </div>
        </fieldset>
      ) : null}

      <DndContext
        sensors={sensors}
        collisionDetection={collision}
        measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
        autoScroll={{ threshold: { x: 0.18, y: 0.12 }, acceleration: 12 }}
        accessibility={{ announcements, screenReaderInstructions: { draggable: SCREEN_READER_INSTRUCTIONS } }}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDragEnd={onDragEnd}
        onDragCancel={() => {
          setDrag(null);
          lastOver.current = null;
        }}
      >
        <div
          role="region"
          aria-label="Itineraries"
          // Snap points help swiping; they would fight the strip's auto-scroll while dragging.
          className={cn(
            "-mx-5 flex scroll-px-5 items-start gap-3 overflow-x-auto overscroll-x-contain px-5 pb-3",
            !drag && "snap-x snap-mandatory",
          )}
        >
          {shown.map((it) => (
            <MixColumn
              key={it.id}
              itinerary={it}
              stops={(display[it.id] ?? []).map((id) => stopOf(id)).filter((s): s is StopView => s !== undefined)}
              all={data}
              origin={trip.origin}
              transportMode={trip.transportMode}
              totalNights={trip.totalNights}
              dragging={drag !== null}
              dropTarget={overColumn === it.id && startColumn !== it.id}
              canMoveTo={itineraries.length > 1}
              nightsOf={(stop) => ({ value: batcher.value(stop.id, stop.nights), pending: batcher.busy(stop.id) })}
              stopHref={(stopId) => stopPath(tripId, stopId)}
              bookAheadHref={bookAheadPath(tripId, it.id)}
              linkState={linkState}
              stopActions={(stop) => ({
                onStep: (delta) => batcher.step(stop.id, stop.nights, delta, stop.placeName),
                onMoveUp: () => moveBy(stop.id, -1),
                onMoveDown: () => moveBy(stop.id, 1),
                onMoveTo: () => show({ kind: "move-to", stopId: stop.id }),
                onEdit: () => show({ kind: "edit", stopId: stop.id }),
                onRemove: () => show({ kind: "remove", stopId: stop.id }),
              })}
              onAdd={() => show({ kind: "add", itineraryId: it.id })}
              onCopy={() => show({ kind: "copy", itineraryId: it.id })}
            />
          ))}
        </div>
        <DragOverlay>
          {activeStop ? (
            <StopDragPreview stop={activeStop} nightsValue={batcher.value(activeStop.id, activeStop.nights)} />
          ) : null}
        </DragOverlay>
      </DndContext>

      <EditStopSheet open={open && dialog?.kind === "edit"} onOpenChange={close} tripId={tripId} stop={dialogStop} />
      <AddStopSheet
        open={open && dialog?.kind === "add"}
        onOpenChange={close}
        tripId={tripId}
        itinerary={dialogItinerary}
      />
      <MoveToDialog
        open={open && dialog?.kind === "move-to"}
        onOpenChange={close}
        placeName={dialogStop?.placeName ?? ""}
        targets={itineraries
          .filter((it) => it.id !== moveToFrom)
          .map((it) => ({
            id: it.id,
            name: it.name,
            stopNames: (display[it.id] ?? []).map((id) => liveStops.get(id)?.placeName ?? ""),
          }))}
        onMove={(target, position) => {
          if (!dialogStop || !moveToFrom) return;
          const m: StopMove = { stopId: dialogStop.id, fromItineraryId: moveToFrom, toItineraryId: target.id, position };
          commit(m, applyMove(display, m));
        }}
      />
      <ConfirmDialog
        open={open && dialog?.kind === "remove"}
        onOpenChange={close}
        title={dialogStop ? `Remove ${dialogStop.placeName}?` : "Remove?"}
        description="Its ideas go with it. You can undo this right after."
        confirmLabel="Remove"
        destructive
        onConfirm={() => dialogStop && remove.mutate({ tripId, stopId: dialogStop.id, placeName: dialogStop.placeName })}
      />
      <PromptDialog
        open={open && dialog?.kind === "copy"}
        onOpenChange={close}
        title="Copy itinerary"
        description="The copy has the same stops and ideas, so you can change it and keep the original."
        label="Name of the copy"
        initial={dialogItinerary ? `${dialogItinerary.name} (copy)` : ""}
        submitLabel="Copy"
        onSubmit={(name) => dialogItinerary && copy.mutate({ tripId, itineraryId: dialogItinerary.id, name })}
      />
    </div>
  );
}
