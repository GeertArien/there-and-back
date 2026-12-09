import { useId, useMemo, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LoadState } from "@/components/LoadState";
import { TEXT_LINK } from "@/components/ItineraryCard";
import { AddPlaceSheet } from "@/components/place/AddPlaceSheet";
import { StarPicker } from "@/components/place/Stars";
import { Thumb } from "@/components/pictures/Picture";
import { placesListQuery, starsMutation } from "@/lib/queries/places";
import { LazyRouteMap } from "@/components/LazyRouteMap";
import { ASIDE_MAP_HEIGHT, SPLIT, SPLIT_ASIDE, SPLIT_MAIN } from "@/lib/layout";
import { canGroupVisits, groupPlaces, isPortOnly, readPlacesView, writePlacesView, type PlaceGroup, type PlacesView } from "@/lib/place-groups";
import { placesShape } from "@/lib/route-shape";
import { placePath, type FromState } from "@/lib/stop-paths";
import { toast } from "@/lib/stores/toast";
import type { ConnectionMode, PlaceSummary, PlaceUseView } from "@/lib/types";
import { portUseText } from "@/lib/travel";
import { itinerariesQuery } from "@/lib/queries/itineraries";
import { cn } from "@/lib/utils";

/** A place that is only a connection's end: its first use, and how many more there are. */
export function portsText(place: Pick<PlaceSummary, "usedIn">, modeOf: (connectionId: string) => ConnectionMode | undefined): string {
  const ports = place.usedIn.filter((u): u is Extract<PlaceUseView, { as: "port" }> => u.as === "port");
  const first = ports[0];
  if (!first) return usedInText(place);
  const more = new Set(ports.map((u) => u.connectionId)).size - 1;
  return `${portUseText(first, modeOf(first.connectionId))}${more > 0 ? ` and ${more} more` : ""}`;
}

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
 * places collected for later. By region (decision 57) they are grouped under
 * quiet headings, most stars first within each; by stars they are one list,
 * the must-sees on top. The choice is remembered on this device. Each row
 * opens the place's page; the stars work straight from the list. A place no
 * itinerary uses any more stays listed.
 */
export function PlacesSection() {
  const { tripId = "" } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const places = useQuery(placesListQuery(tripId));
  const stars = useMutation(starsMutation);
  const [adding, setAdding] = useState(false);
  const [view, setView] = useState<PlacesView>(() => readPlacesView());
  const linkState: FromState = { from: location.pathname };
  // The map beside the list on a wide page: the row (or group heading) under the pointer or focus and its dots are highlighted together.
  const [hot, setHot] = useState<string | null>(null);
  const [hotGroup, setHotGroup] = useState<string[] | null>(null);
  const shape = useMemo(() => placesShape(places.data ?? [], (id) => placePath(tripId, id)), [places.data, tripId]);
  const groups = useMemo(() => groupPlaces(places.data ?? [], view), [places.data, view]);
  // Only to name a port's kind ("Ferry port", "Airport"); without it the text says "Port or station".
  const itineraries = useQuery({ ...itinerariesQuery(tripId), enabled: (places.data ?? []).some(isPortOnly) });
  const modes = useMemo(
    () => new Map((itineraries.data ?? []).flatMap((it) => it.connections.map((c) => [c.id, c.mode] as const))),
    [itineraries.data],
  );

  if (!places.data) return <LoadState query={places} what="the places" />;
  const list = places.data;
  const open = (placeId: string) => void navigate(placePath(tripId, placeId), { state: linkState });
  const choose = (next: PlacesView) => {
    setView(next);
    writePlacesView(next);
  };
  // With some pictures, the rows without one keep the room, so the names stay in line.
  const anyPicture = list.some((p) => p.image);
  // The stars show their new number at once; the list re-sorts when the server answers.
  const starsOf = (place: PlaceSummary) =>
    stars.isPending && stars.variables?.placeId === place.id ? stars.variables.stars : place.stars;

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
            highlight={hotGroup ?? hot}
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
          <>
            <div className="-mb-1 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              {/* What the stars mean, said once, here where they are set. */}
              <p className="text-sm text-muted-foreground">3 stars: must see · 2: want to · 1: maybe</p>
              {canGroupVisits(list) ? <ViewChoice view={view} onChange={choose} /> : null}
            </div>
            <div role="group" aria-label="Places of the trip" className="flex flex-col gap-6">
              {groups.map((group) => (
                <PlaceGroupList
                  key={group.key}
                  group={group}
                  onHotGroup={setHotGroup}
                  renderRow={(place) => (
                    <li
                      key={place.id}
                      aria-label={place.name}
                      data-hot={hot === place.id || hotGroup?.includes(place.id) || undefined}
                      className={cn(
                        "flex items-start gap-3 py-2 transition-colors @3xl:px-2",
                        (hot === place.id || hotGroup?.includes(place.id)) && "bg-tint-soft",
                      )}
                      onMouseEnter={() => setHot(place.id)}
                      onMouseLeave={() => setHot(null)}
                      onFocus={() => setHot(place.id)}
                      onBlur={() => setHot(null)}
                    >
                      {anyPicture ? <Thumb image={place.image} placeName={place.name} keepRoom className="mt-1 size-14" /> : null}
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5 py-1">
                        <Link
                          to={placePath(tripId, place.id)}
                          state={linkState}
                          className={cn(TEXT_LINK, "self-start text-[17px] leading-snug")}
                        >
                          {place.name}
                        </Link>
                        <p className={cn("text-sm text-pretty text-muted-foreground", place.usedIn.length === 0 && "italic")}>
                          {isPortOnly(place) ? portsText(place, (id) => modes.get(id)) : usedInText(place)}
                        </p>
                        {countsText(place) ? <p className="text-sm text-muted-foreground">{countsText(place)}</p> : null}
                      </div>
                      <StarPicker
                        name={place.name}
                        stars={starsOf(place)}
                        onChange={(n) => stars.mutate({ tripId, placeId: place.id, name: place.name, stars: n })}
                        // A port can be starred like any place, but its stars stay in the background until wanted.
                        className={cn("-mr-2", isPortOnly(place) && "opacity-50 transition-opacity focus-within:opacity-100 hover:opacity-100")}
                      />
                    </li>
                  )}
                />
              ))}
            </div>
          </>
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

/** "By region" or "By stars": two quiet buttons, the chosen one pressed. */
function ViewChoice({ view, onChange }: { view: PlacesView; onChange: (view: PlacesView) => void }) {
  const option = (value: PlacesView, label: string) => (
    <button
      type="button"
      aria-pressed={view === value}
      onClick={() => onChange(value)}
      className={cn(
        "min-h-9 rounded-md px-3 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
        view === value ? "bg-card font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
      )}
    >
      {label}
    </button>
  );
  return (
    <div role="group" aria-label="Show the places" className="ml-auto flex rounded-lg bg-muted p-0.5">
      {option("region", "By region")}
      {option("stars", "By stars")}
    </div>
  );
}

/** One group of the list: its quiet heading (none in a flat list) and its rows. */
function PlaceGroupList({
  group,
  renderRow,
  onHotGroup,
}: {
  group: PlaceGroup<PlaceSummary>;
  renderRow: (place: PlaceSummary) => ReactNode;
  onHotGroup: (ids: string[] | null) => void;
}) {
  const headingId = useId();
  const ids = group.places.map((p) => p.id);
  const label = group.title ? `Places in ${group.title}${group.country ? `, ${group.country}` : ""}` : "Places";
  return (
    <section aria-labelledby={group.title ? headingId : undefined} className="flex flex-col gap-1">
      {group.title ? (
        // Pointing at a heading lights up its places on the map beside the list.
        <h3
          id={headingId}
          className="flex items-baseline gap-2 text-sm font-medium tracking-wide text-muted-foreground uppercase"
          onMouseEnter={() => onHotGroup(ids)}
          onMouseLeave={() => onHotGroup(null)}
        >
          <span>{group.title}</span>
          {group.country ? <span className="font-normal tracking-normal normal-case">{group.country}</span> : null}
        </h3>
      ) : null}
      <ul aria-label={label} className="flex flex-col divide-y divide-border border-y @3xl:-mx-2">
        {group.places.map(renderRow)}
      </ul>
    </section>
  );
}
