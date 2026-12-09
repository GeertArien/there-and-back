import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useLocation, useNavigate } from "react-router";
import { MutationObserver, useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Pencil, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { LazyRouteMap } from "@/components/LazyRouteMap";
import { PromptDialog } from "@/components/PromptDialog";
import { PictureStrip } from "@/components/pictures/Collage";
import { AddStopSheet } from "@/components/stop/AddStopSheet";
import { EditPlaceSheet } from "@/components/place/EditPlaceSheet";
import { NightsBatcher } from "@/lib/nights-batcher";
import { chooseMutation, copyMutation, deleteMutation, renameMutation } from "@/lib/queries/itineraries";
import { moveStopMutation, removeStopMutation, stopNightsMutation } from "@/lib/queries/stops";
import { moveConnectionMutation, removeConnectionMutation } from "@/lib/queries/connections";
import { orderOf, sameOrder, shownOrder, stopNumberIn, type ItemMove, type Order } from "@/lib/reorder";
import { itemsById, itemsOf, type RouteItem } from "@/lib/sequence";
import { connectionModeLabel, theConnection } from "@/lib/travel";
import { ASIDE_MAP_HEIGHT, SPLIT, SPLIT_ASIDE, SPLIT_MAIN, SPLIT_REST } from "@/lib/layout";
import { withPopups } from "@/lib/map-popups";
import { routeShape } from "@/lib/route-shape";
import { bookAheadPath, itinerariesPath, itineraryPath, legPath, stopPath, type ItineraryLinkState } from "@/lib/stop-paths";
import type { ItineraryView, StopView, TripDetail } from "@/lib/types";
import { cn } from "@/lib/utils";
import { placeViolations } from "@/lib/violations";
import { ItineraryHeader } from "./ItineraryHeader";
import { ConnectionSheet } from "./ConnectionSheet";
import { ItineraryTotals } from "./ItineraryTotals";
import { StopList } from "./StopList";

type Dialog =
  | { kind: "edit-stop" | "remove-stop"; stopId: string }
  | { kind: "edit-connection" | "remove-connection"; connectionId: string }
  | { kind: "add-stop" | "add-connection" | "copy" | "rename" | "delete" }
  | null;

/**
 * One itinerary on its own page: the place where it is changed by hand.
 * It reads as an itinerary first (stops, nights, dates, legs, totals, what
 * is wrong); "Edit" turns the same list into the editing one: handles to
 * drag, a stepper for the nights, a menu per stop (move up or down, edit,
 * remove) and "Add a stop". Whether it is editing is kept in the page's
 * history entry, so going back to it or reloading keeps it.
 *
 * The order shown is the server's, except while a stop is dragged (see
 * StopList) and while a move is on its way: then the order it was dropped
 * in, laid over the latest data. When the move is answered and refetched,
 * or fails, the server's order shows again; that is the rollback.
 */
export function ItineraryPage({
  tripId,
  trip,
  itinerary,
  itineraries,
}: {
  tripId: string;
  trip: TripDetail;
  itinerary: ItineraryView;
  itineraries: ItineraryView[];
}) {
  const client = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  const stopsHeading = useId();
  const state = (location.state ?? {}) as ItineraryLinkState;
  const editing = state.edit === true;
  const setEditing = (edit: boolean) =>
    void navigate(`${location.pathname}${location.search}`, { replace: true, state: { ...state, edit } });
  // Pages opened from here come back here, under this itinerary's name.
  const linkState = { from: location.pathname, label: itinerary.name };

  const choose = useMutation(chooseMutation);
  const copy = useMutation(copyMutation);
  const rename = useMutation(renameMutation);
  const remove = useMutation(deleteMutation);
  const move = useMutation(moveStopMutation);
  const removeStop = useMutation(removeStopMutation);
  const moveConnection = useMutation(moveConnectionMutation);
  const removeConnection = useMutation(removeConnectionMutation);
  const busy = [choose, copy, rename, remove].some((m) => m.isPending);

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
  const nightsOf = (stop: StopView) => ({ value: batcher.value(stop.id, stop.nights), pending: batcher.busy(stop.id) });

  // The order shown, and the moves on their way: stops and connections in one list (decision 58).
  const [pending, setPending] = useState<Order | null>(null);
  const inFlight = useRef(0);
  const server = useMemo(() => orderOf(itinerary), [itinerary]);
  const byId = useMemo(() => itemsById(itemsOf(itinerary)), [itinerary]);
  const order = shownOrder(server, pending, null);
  const items = order.map((id) => byId.get(id)).filter((i): i is RouteItem => i !== undefined);
  const stops = items.flatMap((i) => (i.type === "stop" ? [i.stop] : []));
  const stopById = useMemo(() => new Map(itinerary.stops.map((s) => [s.id, s])), [itinerary]);
  const connectionById = useMemo(() => new Map(itinerary.connections.map((c) => [c.id, c])), [itinerary]);
  const placed = useMemo(() => placeViolations(itinerary), [itinerary]);
  const current = sameOrder(order, server);
  const shape = useMemo(
    () =>
      withPopups(routeShape(itinerary, trip.origin), itinerary, {
        mode: trip.transportMode,
        stopHref: (stopId) => stopPath(tripId, stopId),
        legHref: (index) => legPath(tripId, itinerary.id, index),
      }),
    [itinerary, trip.origin, trip.transportMode, tripId],
  );
  const hasCrossing = shape.lines.some((l) => l.crossing === "yes");
  const hasConnection = shape.lines.some((l) => l.kind === "connection");

  // The list and the map point at each other: the stop under the pointer or
  // focus in one is highlighted in the other.
  const [hot, setHot] = useState<string | null>(null);
  const [mapRequest, setMapRequest] = useState<{ key: string } | null>(null);
  const mapHolder = useRef<HTMLDivElement>(null);
  const listHolder = useRef<HTMLDivElement>(null);
  /** Side by side, the map sticks beside the list; on a phone it scrolls with the page above it. */
  const sideBySide = () => mapHolder.current !== null && getComputedStyle(mapHolder.current).position === "sticky";
  // A marker clicked beside the list brings its stop into view. On a phone
  // the list is under the map, and jumping down would take the popup away.
  const onMarkerSelect = (key: string) => {
    if (!sideBySide()) return;
    const rows = listHolder.current?.querySelectorAll<HTMLElement>("[data-stop-id], [data-connection-id]") ?? [];
    // A connection's two ends are keyed "<id>:from" and "<id>:to" on the map.
    const id = key.split(":")[0];
    const row = [...rows].find((r) => (r.dataset.stopId ?? r.dataset.connectionId) === id);
    row?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };
  // "Show on map" (a phone's row): up to the map, with the stop's popup open.
  const showOnMap = (stopId: string) => {
    if (!sideBySide()) mapHolder.current?.scrollIntoView({ block: "center", behavior: "smooth" });
    setHot(stopId);
    setMapRequest({ key: stopId });
  };

  /**
   * Shows the move at once, sends it, and lets the server's answer replace
   * it. The position counts stops and connections together, which is what
   * both move_stop and move_connection take.
   */
  const commit = (m: ItemMove, local: Order) => {
    const item = byId.get(m.id);
    if (!item) return;
    setPending(local);
    inFlight.current += 1;
    const sent =
      item.type === "stop"
        ? move.mutateAsync({
            tripId,
            stopId: item.id,
            placeName: item.stop.placeName,
            position: m.position,
            stopNumber: stopNumberIn(local, new Set(stopById.keys()), item.id) ?? undefined,
          })
        : moveConnection.mutateAsync({ tripId, connectionId: item.id, mode: item.connection.mode, name: item.connection.name, position: m.position });
    sent
      .catch(() => {
        // The error is a toast; the server's order comes back below.
      })
      .finally(() => {
        inFlight.current -= 1;
        if (inFlight.current === 0) setPending(null);
      });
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
  const dialogStop = dialog && "stopId" in dialog ? (stopById.get(dialog.stopId) ?? null) : null;
  const dialogConnection = dialog && "connectionId" in dialog ? (connectionById.get(dialog.connectionId) ?? null) : null;

  // Nights at the stops as shown (a stepper tap counts at once) plus the nights on board.
  const nightsShown = stops.reduce((sum, s) => sum + nightsOf(s).value, 0) + itinerary.summary.nightsOnBoard;
  const hasOrigin = Boolean(trip.origin && trip.origin.lat !== null && trip.origin.lon !== null);
  const mapLabel = `Map of the route: ${[
    ...(hasOrigin && trip.origin ? [trip.origin.name] : []),
    ...itemsOf(itinerary).map((i) =>
      i.type === "stop" ? i.stop.placeName : `${connectionModeLabel(i.connection.mode).toLowerCase()} from ${i.connection.fromName} to ${i.connection.toName}`,
    ),
    ...(hasOrigin && trip.origin ? [trip.origin.name] : []),
  ].join(", ")}.`;

  return (
    <article aria-label={itinerary.name} className="flex flex-col gap-7">
      <ItineraryHeader
        itinerary={itinerary}
        busy={busy}
        bookAheadHref={bookAheadPath(tripId, itinerary.id)}
        linkState={linkState}
        actions={{
          onChoose: (chosen) => choose.mutate({ tripId, itineraryId: itinerary.id, chosen }),
          onCopy: () => show({ kind: "copy" }),
          onRename: () => show({ kind: "rename" }),
          onDelete: () => show({ kind: "delete" }),
        }}
      />

      {/* The route's places in pictures, over both columns on a wide page, so the map beside the list keeps its height. */}
      <PictureStrip
        images={itinerary.images}
        label={`Pictures of the places in ${itinerary.name}`}
        hrefOf={(image) => {
          const stop = itinerary.stops.find((s) => s.placeId === image.placeId);
          return stop ? stopPath(tripId, stop.id) : undefined;
        }}
        linkState={linkState}
        className="-mt-2 -mb-1"
      />

      {/* On a phone the map comes first, then the list; on a wide page the list is on the left and the map stays in view on the right. */}
      <div className={SPLIT}>
        <div ref={mapHolder} className={cn(SPLIT_ASIDE, "flex flex-col gap-2")}>
          <LazyRouteMap
            shape={shape}
            label={mapLabel}
            className={cn("h-72 w-full", ASIDE_MAP_HEIGHT)}
            interactive
            highlight={hot}
            onHighlight={setHot}
            onSelect={onMarkerSelect}
            onNavigate={(href) => void navigate(href, { state: linkState })}
            show={mapRequest}
          />
          {hasCrossing ? (
            <p className="text-sm text-muted-foreground">
              A dotted line is a leg that includes a ferry or car shuttle train.
            </p>
          ) : null}
          {hasConnection ? (
            <p className="text-sm text-muted-foreground">
              A blue dashed line is a chosen connection, between its two ends; it is not drawn along the real route.
            </p>
          ) : null}
        </div>

        <section ref={listHolder} aria-labelledby={stopsHeading} className={cn(SPLIT_MAIN, "flex flex-col gap-1")}>
          <div
            className={cn(
              "flex items-center justify-between gap-3",
              // While editing, Done stays in reach on a long list: the bar sticks under the trip's header.
              editing &&
                "sticky top-(--trip-header-height) z-20 -mx-5 border-b bg-background/95 px-5 backdrop-blur supports-[backdrop-filter]:bg-background/85 md:-mx-8 md:px-8 @3xl:mx-0 @3xl:px-0",
            )}
          >
            <h3 id={stopsHeading} className="text-sm font-medium tracking-wide text-muted-foreground uppercase">
              Stops
            </h3>
            {editing ? (
              <Button variant="ghost" className="-mr-3 text-tint hover:text-tint" onClick={() => setEditing(false)}>
                <Check /> Done
              </Button>
            ) : (
              <Button variant="ghost" className="-mr-3 text-muted-foreground" onClick={() => setEditing(true)}>
                <Pencil /> Edit stops
              </Button>
            )}
          </div>

          <StopList
            itineraryName={itinerary.name}
            items={items}
            // Only this itinerary's own legs, as the server has them: not while a move is on its way.
            serverLegs={current ? itinerary.summary.legs : null}
            itineraries={itineraries}
            origin={trip.origin}
            startDate={trip.startDate}
            transportMode={trip.transportMode}
            editing={editing}
            violations={current ? placed : null}
            violationContext={{ legs: itinerary.summary.legs, mode: trip.transportMode }}
            nightsOf={nightsOf}
            stopHref={(stopId) => stopPath(tripId, stopId)}
            legHref={(index) => legPath(tripId, itinerary.id, index)}
            linkState={linkState}
            hotStopId={hot}
            onHotStop={setHot}
            onShowOnMap={showOnMap}
            onStep={(stop, delta) => batcher.step(stop.id, stop.nights, delta, stop.placeName)}
            onMove={commit}
            onEdit={(stop) => show({ kind: "edit-stop", stopId: stop.id })}
            onRemove={(stop) => show({ kind: "remove-stop", stopId: stop.id })}
            onEditConnection={(c) => show({ kind: "edit-connection", connectionId: c.id })}
            onRemoveConnection={(c) => show({ kind: "remove-connection", connectionId: c.id })}
          />

          {editing ? (
            <div className="mt-1 -ml-3 flex flex-wrap gap-x-2">
              <Button variant="ghost" className="text-muted-foreground" onClick={() => show({ kind: "add-stop" })}>
                <Plus /> Add a stop
              </Button>
              <Button variant="ghost" className="text-muted-foreground" onClick={() => show({ kind: "add-connection" })}>
                <Plus /> Add a connection
              </Button>
            </div>
          ) : null}
        </section>

        <div className={SPLIT_REST}>
          <ItineraryTotals
            summary={itinerary.summary}
            nightsShown={nightsShown}
            totalNights={trip.totalNights}
            transportMode={trip.transportMode}
            stopCount={stops.length}
            violations={placed.general}
          />
        </div>
      </div>

      <EditPlaceSheet
        open={open && dialog?.kind === "edit-stop"}
        onOpenChange={close}
        tripId={tripId}
        place={dialogStop ? { id: dialogStop.placeId, name: dialogStop.placeName, description: dialogStop.description } : null}
      />
      <AddStopSheet open={open && dialog?.kind === "add-stop"} onOpenChange={close} tripId={tripId} itinerary={itinerary} />
      <ConnectionSheet
        open={open && (dialog?.kind === "add-connection" || dialog?.kind === "edit-connection")}
        onOpenChange={close}
        tripId={tripId}
        itinerary={itinerary}
        connection={dialog?.kind === "edit-connection" ? dialogConnection : null}
      />
      <ConfirmDialog
        open={open && dialog?.kind === "remove-connection"}
        onOpenChange={close}
        title={dialogConnection ? `Remove ${theConnection(dialogConnection)}?` : "Remove?"}
        description="The route goes by road between its neighbours again. Its two places stay in Places. You can undo this right after."
        confirmLabel="Remove"
        destructive
        onConfirm={() =>
          dialogConnection &&
          removeConnection.mutate({ tripId, connectionId: dialogConnection.id, mode: dialogConnection.mode, name: dialogConnection.name })
        }
      />
      <ConfirmDialog
        open={open && dialog?.kind === "remove-stop"}
        onOpenChange={close}
        title={dialogStop ? `Remove ${dialogStop.placeName}?` : "Remove?"}
        description="The place stays in Places, with its ideas and comments. You can undo this right after."
        confirmLabel="Remove"
        destructive
        onConfirm={() => dialogStop && removeStop.mutate({ tripId, stopId: dialogStop.id, placeName: dialogStop.placeName })}
      />
      <PromptDialog
        open={open && dialog?.kind === "copy"}
        onOpenChange={close}
        title="Copy itinerary"
        description="The copy has the same stops at the same places, so you can change it and keep the original. It opens here."
        label="Name of the copy"
        initial={`${itinerary.name} (copy)`}
        submitLabel="Copy"
        onSubmit={(name) =>
          copy.mutate(
            { tripId, itineraryId: itinerary.id, name },
            {
              onSuccess: (result) =>
                void navigate(itineraryPath(tripId, result.itinerary.id), {
                  state: { from: itinerariesPath(tripId), edit: editing } satisfies ItineraryLinkState,
                }),
            },
          )
        }
      />
      <PromptDialog
        open={open && dialog?.kind === "rename"}
        onOpenChange={close}
        title="Rename itinerary"
        label="Name"
        initial={itinerary.name}
        submitLabel="Rename"
        onSubmit={(name) => {
          if (name !== itinerary.name) rename.mutate({ tripId, itineraryId: itinerary.id, name });
        }}
      />
      <ConfirmDialog
        open={open && dialog?.kind === "delete"}
        onOpenChange={close}
        title={`Delete "${itinerary.name}"?`}
        description="Its stops go with it; their places stay in Places. You can undo this right after."
        confirmLabel="Delete"
        destructive
        onConfirm={() => {
          // To Itineraries at once: this page is about to have nothing to show. The
          // notice with Undo comes from the mutation, which outlives the page.
          remove.mutate({ tripId, itineraryId: itinerary.id, name: itinerary.name });
          void navigate(itinerariesPath(tripId), { replace: true });
        }}
      />
    </article>
  );
}
