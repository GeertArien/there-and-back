import { useMemo, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LoadState } from "@/components/LoadState";
import { TEXT_LINK } from "@/components/ItineraryCard";
import { AddPlaceSheet } from "@/components/place/AddPlaceSheet";
import { StarToggle } from "@/components/place/StarMark";
import { placesListQuery, starPlaceMutation } from "@/lib/queries/places";
import { LazyRouteMap } from "@/components/LazyRouteMap";
import { ASIDE_MAP_HEIGHT, SPLIT, SPLIT_ASIDE, SPLIT_MAIN } from "@/lib/layout";
import { placesShape } from "@/lib/route-shape";
import { placePath, type FromState } from "@/lib/stop-paths";
import { toast } from "@/lib/stores/toast";
import type { PlaceSummary } from "@/lib/types";
import { cn } from "@/lib/utils";

/** "In “Southern Coasts” and “Slow Heart”", "In “A”, “B” and 2 more", or that no itinerary uses it. */
export function usedInText(place: Pick<PlaceSummary, "usedIn">): string {
  const names = [...new Set(place.usedIn.map((u) => `“${u.itineraryName}”`))];
  if (names.length === 0) return "Not used in an itinerary";
  if (names.length === 1) return `In ${names[0]}`;
  if (names.length === 2) return `In ${names[0]} and ${names[1]}`;
  return `In ${names[0]}, ${names[1]} and ${names.length - 2} more`;
}

/** "2 ideas · 1 comment"; empty when there are neither. */
export function countsText(place: Pick<PlaceSummary, "ideasCount" | "commentsCount">): string {
  const parts: string[] = [];
  if (place.ideasCount > 0) parts.push(`${place.ideasCount} ${place.ideasCount === 1 ? "idea" : "ideas"}`);
  if (place.commentsCount > 0) parts.push(`${place.commentsCount} ${place.commentsCount === 1 ? "comment" : "comments"}`);
  return parts.join(" · ");
}

/**
 * Places: every location the trip's itineraries use now or used before, and
 * places collected for later, starred first and then by name (as the server
 * sorts them). Each row opens the place's page; the star works straight
 * from the list. A place no itinerary uses any more stays listed.
 */
export function PlacesSection() {
  const { tripId = "" } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const places = useQuery(placesListQuery(tripId));
  const star = useMutation(starPlaceMutation);
  const [adding, setAdding] = useState(false);
  const linkState: FromState = { from: location.pathname };
  // The map beside the list on a wide page; the row under the pointer or focus and its dot are highlighted together.
  const [hot, setHot] = useState<string | null>(null);
  const shape = useMemo(() => placesShape(places.data ?? [], (id) => placePath(tripId, id)), [places.data, tripId]);

  if (!places.data) return <LoadState query={places} what="the places" />;
  const list = places.data;
  const open = (placeId: string) => void navigate(placePath(tripId, placeId), { state: linkState });
  const hotProps = (id: string) => ({
    onMouseEnter: () => setHot(id),
    onMouseLeave: () => setHot(null),
    onFocus: () => setHot(id),
    onBlur: () => setHot(null),
  });

  return (
    <section aria-labelledby="places-heading" className={SPLIT}>
      {/* The segmented control above already says where we are. */}
      <h2 id="places-heading" className="sr-only">
        Places
      </h2>

      {/* Only beside the list: on a phone the list is the page, and a hidden map never loads (LazyRouteMap). */}
      {list.length > 0 ? (
        <div className={cn(SPLIT_ASIDE, "hidden @3xl:block")}>
          <LazyRouteMap
            shape={shape}
            label={`Map of the trip's places: ${list.map((p) => p.name).join(", ")}.`}
            className={cn("w-full", ASIDE_MAP_HEIGHT)}
            interactive
            highlight={hot}
            onHighlight={setHot}
            onNavigate={(href) => void navigate(href, { state: linkState })}
          />
        </div>
      ) : null}

      <div className={cn(SPLIT_MAIN, "flex flex-col gap-4")}>
        {list.length === 0 ? (
          <p className="text-muted-foreground">
            No places yet. Every place an itinerary goes to is listed here, and you can add one to keep for later.
          </p>
        ) : (
          <ul aria-label="Places of the trip" className="flex flex-col divide-y divide-border border-y @3xl:-mx-2">
            {list.map((place) => {
              const counts = countsText(place);
              // The star shows its new state at once; the list re-sorts when the server answers.
              const starred = star.isPending && star.variables?.placeId === place.id ? star.variables.starred : place.starred;
              return (
                <li
                  key={place.id}
                  aria-label={place.name}
                  data-hot={hot === place.id || undefined}
                  className={cn("flex items-start gap-2 py-2 transition-colors @3xl:px-2", hot === place.id && "bg-tint-soft")}
                  {...hotProps(place.id)}
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5 py-1">
                    <Link
                      to={placePath(tripId, place.id)}
                      state={linkState}
                      className={cn(TEXT_LINK, "self-start text-[17px] leading-snug")}
                    >
                      {place.name}
                    </Link>
                    <p className={cn("text-sm text-pretty", place.usedIn.length === 0 ? "text-muted-foreground italic" : "text-muted-foreground")}>
                      {usedInText(place)}
                    </p>
                    {counts ? <p className="text-sm text-muted-foreground">{counts}</p> : null}
                  </div>
                  <StarToggle
                    name={place.name}
                    starred={starred}
                    disabled={star.isPending && star.variables?.placeId === place.id}
                    onToggle={() => star.mutate({ tripId, placeId: place.id, name: place.name, starred: !place.starred })}
                    className="-mr-2"
                  />
                </li>
              );
            })}
          </ul>
        )}

        <Button variant="outline" className="self-start" onClick={() => setAdding(true)}>
          <Plus /> Add a place
        </Button>
      </div>

      <AddPlaceSheet
        open={adding}
        onOpenChange={setAdding}
        tripId={tripId}
        onAdded={(placeId) => {
          setAdding(false);
          open(placeId);
        }}
        onExisting={(placeId) => {
          setAdding(false);
          const known = list.find((p) => p.id === placeId);
          toast.info(`${known?.name ?? "That place"} is already one of the trip's places.`);
          open(placeId);
        }}
      />
    </section>
  );
}
