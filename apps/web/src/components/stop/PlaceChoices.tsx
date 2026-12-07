import { useCallback, useId, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { placesQuery } from "@/lib/queries/stops";
import { lookupResult, type PlaceLookup } from "@/lib/places";
import type { PlaceMatch } from "@/lib/stop-types";

/**
 * Looks a typed name up with find_place. Null when the lookup itself failed
 * (geocoding down): the form then sends the name and lets the server say.
 */
export function usePlaceLookup(): (name: string, country?: string) => Promise<PlaceLookup | null> {
  const client = useQueryClient();
  return useCallback(
    async (name, country) => {
      try {
        return lookupResult(await client.fetchQuery(placesQuery(name, country)));
      } catch {
        return null;
      }
    },
    [client],
  );
}

/**
 * The step before sending a place name: look it up, and when it can mean
 * places far apart, ask which. `check` resolves with the coordinates to send
 * (empty: let the server look the name up) or null while the people choose;
 * `pick` gives the coordinates of the chosen one.
 */
export function usePlaceStep() {
  const lookup = usePlaceLookup();
  const [choices, setChoices] = useState<{ name: string; places: PlaceMatch[] } | null>(null);
  const [looking, setLooking] = useState(false);

  const check = async (name: string, country?: string): Promise<{ lat?: number; lon?: number } | null> => {
    setLooking(true);
    const result = await lookup(name, country);
    setLooking(false);
    if (result?.kind === "choose") {
      setChoices({ name, places: result.places });
      return null;
    }
    setChoices(null);
    // One place, none (the server's answer says so) or no lookup: the server looks the name up.
    return {};
  };

  /**
   * Like `check`, for update_place, which takes coordinates and does not look
   * names up: one place found gives its coordinates, "none" that nothing
   * matched, and an empty object that the lookup itself failed.
   */
  const locate = async (name: string, country?: string): Promise<{ lat?: number; lon?: number } | "none" | null> => {
    setLooking(true);
    const result = await lookup(name, country);
    setLooking(false);
    setChoices(result?.kind === "choose" ? { name, places: result.places } : null);
    if (result?.kind === "choose") return null;
    if (result?.kind === "found") return { lat: result.place.lat, lon: result.place.lon };
    return result?.kind === "none" ? "none" : {};
  };

  return {
    choices,
    looking,
    check,
    locate,
    /** The typed name changed: earlier choices no longer apply. */
    reset: () => setChoices(null),
    coordinatesOf: (place: PlaceMatch) => ({ lat: place.lat, lon: place.lon }),
  };
}

/** "Which Whitby?": the places a name can mean, as plain buttons; picking one uses it. */
export function PlaceChoices({
  name,
  places,
  disabled,
  onPick,
}: {
  name: string;
  places: PlaceMatch[];
  disabled?: boolean;
  onPick: (place: PlaceMatch) => void;
}) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className="flex flex-col gap-1.5">
      <p id={id} className="text-sm">
        There is more than one {name}. Which one?
      </p>
      <ul className="flex flex-col divide-y divide-border rounded-md border">
        {places.map((place) => (
          <li key={`${place.lat},${place.lon}`}>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onPick(place)}
              className="flex min-h-11 w-full flex-col items-start justify-center px-3 py-2 text-left text-[15px] leading-snug outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
            >
              {place.label}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
