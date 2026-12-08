import { useId, useMemo, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { useMutation } from "@tanstack/react-query";
import { ChevronRight, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { LazyRouteMap } from "@/components/LazyRouteMap";
import { TEXT_LINK } from "@/components/ItineraryCard";
import { nights } from "@/lib/format";
import { deletePlaceMutation, starPlaceMutation } from "@/lib/queries/places";
import { SPLIT, SPLIT_ASIDE, SPLIT_MAIN, SPLIT_REST } from "@/lib/layout";
import { pointShape } from "@/lib/route-shape";
import { itineraryPath, placesPath, stopPath, type FromState } from "@/lib/stop-paths";
import type { PlaceDetail as Place } from "@/lib/types";
import { cn } from "@/lib/utils";
import { CommentList } from "./CommentList";
import { EditPlaceSheet } from "./EditPlaceSheet";
import { IdeaList } from "./IdeaList";
import { StarToggle } from "./StarMark";

/** "Southern Coasts" and "Slow Heart": itinerary names for a sentence. */
export function itineraryNames(names: string[]): string {
  const q = [...new Set(names)].map((n) => `“${n}”`);
  return q.length < 2 ? q.join("") : `${q.slice(0, -1).join(", ")} and ${q.at(-1)}`;
}

const HEADING = "text-sm font-medium tracking-wide text-muted-foreground uppercase";

/**
 * One place of the trip, where everything that belongs to the place is
 * changed: its star, name and shared description, its ideas and comments.
 * Every itinerary that goes there shows the same (decision 48); "Used in"
 * leads to each of those stops. A place no itinerary uses can be deleted.
 */
export function PlaceDetail({ tripId, place }: { tripId: string; place: Place }) {
  const location = useLocation();
  const navigate = useNavigate();
  const ids = { used: useId(), ideas: useId(), comments: useId() };
  const [dialog, setDialog] = useState<"edit" | "delete" | null>(null);
  const shape = useMemo(() => pointShape(place.id, place.name, place.lat, place.lon), [place.id, place.name, place.lat, place.lon]);
  const star = useMutation(starPlaceMutation);
  const remove = useMutation(deletePlaceMutation);
  // Pages opened from here come back here, under the place's name.
  const linkState: FromState = { from: location.pathname, label: place.name };
  const itineraryCount = new Set(place.usedIn.map((u) => u.itineraryId)).size;
  const starred = star.isPending && star.variables ? star.variables.starred : place.starred;

  return (
    // Wide: the text, ideas and comments on the left at a comfortable line length, the map beside them.
    <article className={cn(SPLIT, "gap-8")}>
      <div className={cn(SPLIT_MAIN, "flex flex-col gap-8")}>
        <header className="flex items-start gap-2">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <h2 className="font-display text-3xl leading-tight wrap-anywhere">{place.name}</h2>
            <p className="text-muted-foreground">
              {itineraryCount === 0
                ? "Not used in an itinerary"
                : itineraryCount === 1
                  ? "In 1 itinerary"
                  : `In ${itineraryCount} itineraries`}
            </p>
          </div>
          <StarToggle
            name={place.name}
            starred={starred}
            disabled={star.isPending}
            onToggle={() => star.mutate({ tripId, placeId: place.id, name: place.name, starred: !place.starred })}
            className="-mr-2"
          />
        </header>

        <section aria-label="Description" className="flex flex-col gap-2">
          {place.description.trim() ? (
            <p className="font-display text-lg leading-relaxed whitespace-pre-line">{place.description}</p>
          ) : (
            <p className="text-muted-foreground">No description written down yet.</p>
          )}
          <p className="text-sm text-muted-foreground">Shared by every itinerary that goes to {place.name}.</p>
          <Button variant="ghost" className="-ml-3 self-start text-muted-foreground" onClick={() => setDialog("edit")}>
            <Pencil /> Edit name and description
          </Button>
        </section>
      </div>

      <div className={SPLIT_ASIDE}>
        <LazyRouteMap shape={shape} label={`Map of ${place.name}.`} className="h-48 w-full @3xl:h-96" interactive />
      </div>

      <div className={cn(SPLIT_REST, "flex flex-col gap-8")}>
        <section aria-labelledby={ids.used} className="flex flex-col gap-2">
          <h3 id={ids.used} className={HEADING}>
            Used in
          </h3>
          {place.usedIn.length === 0 ? (
            <p className="text-muted-foreground">No itinerary goes here at the moment. The place stays here, with its ideas and comments.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-border border-y">
              {place.usedIn.map((use) => (
                <li key={use.stopId} className="flex items-center justify-between gap-3">
                  <Link
                    to={itineraryPath(tripId, use.itineraryId)}
                    state={linkState}
                    className={cn(TEXT_LINK, "flex min-h-11 items-center py-1 font-normal")}
                  >
                    {use.itineraryName}
                  </Link>
                  <Link
                    to={stopPath(tripId, use.stopId)}
                    state={linkState}
                    aria-label={`The stop in ${use.itineraryName}: ${nights(use.nights)}`}
                    className="-mr-2 flex min-h-11 shrink-0 items-center gap-1 rounded-md px-2 text-[15px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {nights(use.nights)}
                    <ChevronRight className="size-4 opacity-60" aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby={ids.ideas} className="flex flex-col gap-3">
          <h3 id={ids.ideas} className={HEADING}>
            Ideas
          </h3>
          <IdeaList tripId={tripId} place={place} />
        </section>

        <section aria-labelledby={ids.comments} className="flex flex-col gap-3">
          <h3 id={ids.comments} className={HEADING}>
            Comments
          </h3>
          <CommentList tripId={tripId} place={place} />
        </section>

        <section aria-label="Delete" className="flex flex-col gap-2 border-t pt-4">
          {place.usedIn.length === 0 ? (
            <Button variant="ghost" className="-ml-3 self-start text-destructive hover:text-destructive" onClick={() => setDialog("delete")}>
              <Trash2 /> Delete {place.name}
            </Button>
          ) : (
            // The server refuses it too; saying so here spares a refused tap.
            <p className="text-sm text-muted-foreground">
              {place.name} can be deleted once no itinerary uses it: now {itineraryNames(place.usedIn.map((u) => u.itineraryName))}{" "}
              {itineraryCount === 1 ? "does" : "do"}.
            </p>
          )}
        </section>
      </div>

      <EditPlaceSheet
        open={dialog === "edit"}
        onOpenChange={(open) => setDialog(open ? "edit" : null)}
        tripId={tripId}
        place={place}
        usedIn={itineraryCount}
      />
      <ConfirmDialog
        open={dialog === "delete"}
        onOpenChange={(open) => setDialog(open ? "delete" : null)}
        title={`Delete ${place.name}?`}
        description="Its ideas and comments go with it. You can undo this right after."
        confirmLabel="Delete"
        destructive
        onConfirm={() => {
          // To Places at once, as when an itinerary is deleted: this page is
          // about to have nothing to show. The notice with Undo (or the
          // server's refusal) comes from the mutation, which outlives the page.
          remove.mutate({ tripId, placeId: place.id, name: place.name });
          void navigate(placesPath(tripId), { replace: true });
        }}
      />
    </article>
  );
}
