import { useId, useMemo, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronRight, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { LazyRouteMap } from "@/components/LazyRouteMap";
import { TEXT_LINK } from "@/components/ItineraryCard";
import { Gallery, HiddenPictures, PictureMenu, type GalleryActions } from "@/components/pictures/Gallery";
import { nights } from "@/lib/format";
import { deletePlaceMutation, pictureMutation, refreshPicturesMutation, starsMutation } from "@/lib/queries/places";
import { SPLIT, SPLIT_ASIDE, SPLIT_MAIN, SPLIT_REST } from "@/lib/layout";
import { pointShape } from "@/lib/route-shape";
import { itineraryPath, legPath, placesPath, stopPath, type FromState } from "@/lib/stop-paths";
import { itinerariesQuery } from "@/lib/queries/itineraries";
import { portUseText } from "@/lib/travel";
import type { PlaceDetail as Place } from "@/lib/types";
import { cn } from "@/lib/utils";
import { AskAssistant } from "@/assistant/AskAssistant";
import { CommentList } from "./CommentList";
import { EditPlaceSheet } from "./EditPlaceSheet";
import { IdeaList } from "./IdeaList";
import { RegionSheet } from "./RegionSheet";
import { StarPicker } from "./Stars";

/** "Wales · United Kingdom", "Wales", or "" when neither is known. */
export function regionText(place: { region: string; country: string }): string {
  return [place.region.trim(), place.country.trim()].filter(Boolean).join(" · ");
}

/** "Southern Coasts" and "Slow Heart": itinerary names for a sentence. */
export function itineraryNames(names: string[]): string {
  const q = [...new Set(names)].map((n) => `“${n}”`);
  return q.length < 2 ? q.join("") : `${q.slice(0, -1).join(", ")} and ${q.at(-1)}`;
}

const HEADING = "text-sm font-medium tracking-wide text-muted-foreground uppercase";

/**
 * One place of the trip, where everything that belongs to the place is
 * changed: its stars, region, pictures, name and shared description, its
 * ideas and comments. Every itinerary that goes there shows the same
 * (decision 48); "Used in" leads to each of those stops. A place no
 * itinerary uses can be deleted.
 */
export function PlaceDetail({ tripId, place }: { tripId: string; place: Place }) {
  const location = useLocation();
  const navigate = useNavigate();
  const ids = { used: useId(), ideas: useId(), comments: useId() };
  const [dialog, setDialog] = useState<"edit" | "delete" | "region" | "hidden" | null>(null);
  const shape = useMemo(() => pointShape(place.id, place.name, place.lat, place.lon), [place.id, place.name, place.lat, place.lon]);
  const stars = useMutation(starsMutation);
  const pictures = useMutation(pictureMutation);
  const refresh = useMutation(refreshPicturesMutation);
  const remove = useMutation(deletePlaceMutation);
  // Pages opened from here come back here, under the place's name.
  const linkState: FromState = { from: location.pathname, label: place.name };
  const itineraryCount = new Set(place.usedIn.map((u) => u.itineraryId)).size;
  const shownStars = stars.isPending && stars.variables ? stars.variables.stars : place.stars;
  const where = regionText(place);
  const hiddenUrls = place.hiddenImages.map((i) => i.url);
  const base = { tripId, placeId: place.id, name: place.name };
  const pictureActions: GalleryActions = {
    hiddenCount: place.hiddenImages.length,
    onCover: (image) => pictures.mutate({ ...base, change: { kind: "cover", url: image.url } }),
    onHide: (image) =>
      pictures.mutate({ ...base, change: { kind: "hide", url: image.url, hidden: hiddenUrls, cover: place.coverImageUrl } }),
    onShowHidden: () => setDialog("hidden"),
    onRefresh: () => refresh.mutate(base),
  };
  const hasGallery = place.images.length > 0 || place.imagesPending;
  // A port's kind ("Ferry port", "Airport") and its connection's leg, from the itineraries when they are loaded.
  const itineraries = useQuery({ ...itinerariesQuery(tripId), enabled: place.usedAsPort });
  const { connectionModes, connectionLegs } = useMemo(() => {
    const all = (itineraries.data ?? []).flatMap((it) => it.connections.map((c) => ({ it, c })));
    return {
      connectionModes: new Map(all.map(({ c }) => [c.id, c.mode])),
      connectionLegs: new Map(all.map(({ it, c }) => [c.id, legPath(tripId, it.id, c.legIndex)])),
    };
  }, [itineraries.data, tripId]);

  return (
    // Wide: the pictures, text, ideas and comments on the left at a comfortable line length, the map beside them.
    <article className={cn(SPLIT, "gap-8")}>
      <div className={cn(SPLIT_MAIN, "flex flex-col gap-6")}>
        <Gallery placeName={place.name} images={place.images} pending={place.imagesPending} actions={pictureActions} />

        <header className="flex flex-col gap-1">
          {/* The name and the stars share a line; what follows has the whole width, so the region is never cut short. */}
          <div className="flex items-start gap-2">
            <h2 className="min-w-0 flex-1 font-display text-3xl leading-tight wrap-anywhere">{place.name}</h2>
            <div className="-mt-1 -mr-2 flex shrink-0 items-center">
              <StarPicker name={place.name} stars={shownStars} hint onChange={(n) => stars.mutate({ ...base, stars: n })} />
              {/* Without a gallery its menu is not there: the picture actions wait here. */}
              {!hasGallery ? <PictureMenu placeName={place.name} actions={pictureActions} triggerClassName="text-muted-foreground" /> : null}
            </div>
          </div>
          <p className="text-muted-foreground">
            {itineraryCount === 0
              ? "Not used in an itinerary"
              : itineraryCount === 1
                ? "In 1 itinerary"
                : `In ${itineraryCount} itineraries`}
          </p>
          <p className="-ml-1 flex min-w-0 items-center text-muted-foreground">
            <button
              type="button"
              onClick={() => setDialog("region")}
              aria-label={where ? `Region: ${where}. Change the region` : "No region yet. Set the region"}
              className="flex min-h-9 min-w-0 items-center gap-1.5 rounded-md px-1 text-left outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="truncate">{where || "No region yet"}</span>
              <Pencil className="size-3.5 shrink-0 opacity-60" aria-hidden />
            </button>
          </p>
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
              {place.usedIn.map((use) =>
                use.as === "port" ? (
                  // A connection's terminal, station or airport (decision 59), said quietly; it opens the connection's leg.
                  <li key={`${use.connectionId}-${use.end}`} className="flex items-center justify-between gap-3">
                    <Link
                      to={connectionLegs.get(use.connectionId) ?? itineraryPath(tripId, use.itineraryId)}
                      state={linkState}
                      className="flex min-h-11 min-w-0 items-center rounded-sm py-1 text-[15px] text-muted-foreground underline decoration-border underline-offset-4 outline-none wrap-anywhere hover:text-foreground hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {portUseText(use, connectionModes.get(use.connectionId))}
                    </Link>
                  </li>
                ) : (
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
                ),
              )}
            </ul>
          )}
        </section>

        <section aria-labelledby={ids.ideas} className="flex flex-col gap-3">
          <h3 id={ids.ideas} className={HEADING}>
            Ideas
          </h3>
          <IdeaList tripId={tripId} place={place} />
          {/* Where to eat, what to see, how to get around: what the assistant looks up for a place. */}
          <AskAssistant subject={{ type: "place", id: place.id, name: place.name }} className="-ml-2" />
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
      <RegionSheet
        open={dialog === "region"}
        onOpenChange={(open) => setDialog(open ? "region" : null)}
        tripId={tripId}
        place={place}
      />
      <HiddenPictures
        open={dialog === "hidden"}
        onOpenChange={(open) => setDialog(open ? "hidden" : null)}
        placeName={place.name}
        images={place.hiddenImages}
        onShow={(image) => pictures.mutate({ ...base, change: { kind: "show", url: image.url, hidden: hiddenUrls } })}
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
