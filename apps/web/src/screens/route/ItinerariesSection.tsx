import { useState } from "react";
import { useLocation, useParams } from "react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ItineraryCard } from "@/components/ItineraryCard";
import { LoadState } from "@/components/LoadState";
import { PromptDialog } from "@/components/PromptDialog";
import { chooseMutation, copyMutation, deleteMutation, itinerariesQuery, renameMutation } from "@/lib/queries/itineraries";
import { tripQuery } from "@/lib/queries/trips";
import { bookAheadPath, itineraryPath, stopPath, type FromState, type ItineraryLinkState } from "@/lib/stop-paths";
import type { ItineraryView } from "@/lib/types";

type Dialog = { kind: "copy" | "rename" | "delete"; itinerary: ItineraryView } | null;

/**
 * Itineraries (first Compare, then Options): the trip's itineraries one above the
 * other, each as a read-only summary with its stops, totals, violations and a
 * small map. One can be chosen; each can be copied, renamed or deleted, and
 * opened on its own page, where its stops are changed by hand.
 */
export function ItinerariesSection() {
  const { tripId = "" } = useParams();
  const location = useLocation();
  const trip = useQuery(tripQuery(tripId));
  const itineraries = useQuery(itinerariesQuery(tripId));
  // The dialog's content stays while it animates closed; `open` says whether it shows.
  const [dialog, setDialog] = useState<Dialog>(null);
  const [open, setOpen] = useState(false);
  const show = (kind: "copy" | "rename" | "delete", itinerary: ItineraryView) => {
    setDialog({ kind, itinerary });
    setOpen(true);
  };

  const choose = useMutation(chooseMutation);
  const copy = useMutation(copyMutation);
  const rename = useMutation(renameMutation);
  const remove = useMutation(deleteMutation);

  // Which itinerary has a change running, so its buttons wait for it.
  const busy = new Set(
    [choose, copy, rename, remove].filter((m) => m.isPending && m.variables).map((m) => m.variables!.itineraryId),
  );
  // Choosing one also unchooses another: hold every Choose while that runs.
  const choosing = choose.isPending;

  if (!trip.data) return <LoadState query={trip} what="the trip" />;
  if (!itineraries.data) return <LoadState query={itineraries} what="the itineraries" />;

  const list = itineraries.data;
  const close = (next: boolean) => {
    if (!next) setOpen(false);
  };

  return (
    <section aria-labelledby="itineraries-heading" className="flex flex-col gap-6">
      {/* The segmented control above already says where we are. */}
      <h2 id="itineraries-heading" className="sr-only">
        Itineraries
      </h2>

      {list.length === 0 ? (
        <p className="max-w-2xl text-muted-foreground">
          No itineraries yet. The assistant can work out a few from the brief.
        </p>
      ) : (
        // Side by side once there is room, to compare the options: two, then three across.
        <div className="grid grid-cols-1 gap-6 @2xl:grid-cols-2 @5xl:grid-cols-3">
          {list.map((it) => (
            <ItineraryCard
              key={it.id}
              itinerary={it}
              origin={trip.data.origin}
              transportMode={trip.data.transportMode}
              busy={busy.has(it.id) || choosing}
              links={{
                itinerary: itineraryPath(tripId, it.id),
                stop: (stopId) => stopPath(tripId, stopId),
                bookAhead: bookAheadPath(tripId, it.id),
                state: { from: location.pathname } satisfies FromState,
                editState: { from: location.pathname, edit: true } satisfies ItineraryLinkState,
              }}
              actions={{
                onChoose: (chosen) => choose.mutate({ tripId, itineraryId: it.id, chosen }),
                onCopy: () => show("copy", it),
                onRename: () => show("rename", it),
                onDelete: () => show("delete", it),
              }}
            />
          ))}
        </div>
      )}

      <PromptDialog
        open={open && dialog?.kind === "copy"}
        onOpenChange={close}
        title="Copy itinerary"
        description="The copy has the same stops at the same places, so you can change it and keep the original."
        label="Name of the copy"
        initial={dialog ? `${dialog.itinerary.name} (copy)` : ""}
        submitLabel="Copy"
        onSubmit={(name) => dialog && copy.mutate({ tripId, itineraryId: dialog.itinerary.id, name })}
      />
      <PromptDialog
        open={open && dialog?.kind === "rename"}
        onOpenChange={close}
        title="Rename itinerary"
        label="Name"
        initial={dialog?.itinerary.name ?? ""}
        submitLabel="Rename"
        onSubmit={(name) => {
          if (dialog && name !== dialog.itinerary.name) {
            rename.mutate({ tripId, itineraryId: dialog.itinerary.id, name });
          }
        }}
      />
      <ConfirmDialog
        open={open && dialog?.kind === "delete"}
        onOpenChange={close}
        title={dialog ? `Delete "${dialog.itinerary.name}"?` : "Delete?"}
        description="Its stops go with it; their places stay in Places. You can undo this right after."
        confirmLabel="Delete"
        destructive
        onConfirm={() =>
          dialog && remove.mutate({ tripId, itineraryId: dialog.itinerary.id, name: dialog.itinerary.name })
        }
      />
    </section>
  );
}
