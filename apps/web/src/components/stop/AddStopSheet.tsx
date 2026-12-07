import { useId, useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { SHEET_CLASSES } from "@/components/ui/sheet";
import { errorMessage } from "@/lib/api";
import { notFoundText, placeNotFound } from "@/lib/places";
import { addStopMutation } from "@/lib/queries/stops";
import type { PlaceMatch } from "@/lib/stop-types";
import { PlaceChoices, usePlaceStep } from "./PlaceChoices";

/**
 * Adds a stop at the end of an itinerary (it can be moved after): a place
 * name, an optional country to help the lookup, nights and a description. A name that
 * means places far apart asks which one first.
 */
export function AddStopSheet({
  open,
  onOpenChange,
  tripId,
  itinerary,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tripId: string;
  itinerary: { id: string; name: string } | null;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={SHEET_CLASSES}>
        <div className="flex flex-col gap-1.5 pr-8">
          <DialogTitle className="font-display text-xl font-normal">Add a stop</DialogTitle>
          <DialogDescription>{itinerary ? `At the end of "${itinerary.name}"; move it after.` : ""}</DialogDescription>
        </div>
        {open && itinerary ? (
          <AddStopForm tripId={tripId} itinerary={itinerary} onDone={() => onOpenChange(false)} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

const COUNTRY = /^[A-Za-z]{2}$/;

function AddStopForm({
  tripId,
  itinerary,
  onDone,
}: {
  tripId: string;
  itinerary: { id: string; name: string };
  onDone: () => void;
}) {
  const id = useId();
  const [name, setName] = useState("");
  const [country, setCountry] = useState("");
  const [nightsText, setNightsText] = useState("2");
  const [description, setDescription] = useState("");
  const [problem, setProblem] = useState<{ field: "name" | "country" | "nights"; text: string } | null>(null);
  const place = usePlaceStep();
  const add = useMutation({
    ...addStopMutation,
    onSuccess: async (...args) => {
      await addStopMutation.onSuccess?.(...args);
      onDone();
    },
  });

  const nightsValue = Number(nightsText);
  const missing = placeNotFound(add.error);
  const nameError =
    problem?.field === "name" ? problem.text : missing !== null && missing === name.trim() ? notFoundText(missing) : null;
  const otherError = add.error && missing === null ? errorMessage(add.error) : null;
  const busy = add.isPending || place.looking;

  const send = (coords: { lat?: number; lon?: number }) => {
    add.mutate({
      tripId,
      itineraryId: itinerary.id,
      itineraryName: itinerary.name,
      input: {
        placeName: name.trim(),
        nights: nightsValue,
        ...(description.trim() ? { description: description.trim() } : {}),
        ...(country.trim() ? { country: country.trim().toUpperCase() } : {}),
        ...coords,
      },
    });
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setProblem({ field: "name", text: "Give the place where you sleep." });
    if (country.trim() && !COUNTRY.test(country.trim())) {
      return setProblem({ field: "country", text: "Use a two-letter country code, e.g. GB." });
    }
    if (!Number.isInteger(nightsValue) || nightsValue < 1) {
      return setProblem({ field: "nights", text: "Use a whole number of nights, at least 1." });
    }
    setProblem(null);
    add.reset();
    const coords = await place.check(name.trim(), country.trim() || undefined);
    if (coords) send(coords);
  };

  const pick = (p: PlaceMatch) => send(place.coordinatesOf(p));

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <div className="flex gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <Label htmlFor={`${id}-name`}>Place</Label>
          <Input
            id={`${id}-name`}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              place.reset();
              if (problem?.field === "name") setProblem(null);
            }}
            placeholder="York"
            autoComplete="off"
            autoFocus
            aria-invalid={nameError ? true : undefined}
            aria-describedby={nameError ? `${id}-name-error` : undefined}
          />
        </div>
        <div className="flex w-24 flex-col gap-2">
          <Label htmlFor={`${id}-country`}>Country</Label>
          <Input
            id={`${id}-country`}
            value={country}
            onChange={(e) => {
              setCountry(e.target.value);
              place.reset();
            }}
            placeholder="GB"
            maxLength={2}
            autoComplete="off"
            autoCapitalize="characters"
            aria-describedby={`${id}-country-hint`}
            aria-invalid={problem?.field === "country" ? true : undefined}
          />
        </div>
      </div>
      <p id={`${id}-country-hint`} className="-mt-2 text-sm text-muted-foreground">
        The country is optional; a two-letter code helps find the place.
      </p>
      {nameError || problem?.field === "country" ? (
        <p id={`${id}-name-error`} className="-mt-2 text-sm text-attention" role="alert">
          {nameError ?? problem?.text}
        </p>
      ) : null}
      {place.choices ? (
        <PlaceChoices name={place.choices.name} places={place.choices.places} disabled={busy} onPick={pick} />
      ) : null}

      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-nights`}>Nights</Label>
        <Input
          id={`${id}-nights`}
          type="number"
          inputMode="numeric"
          min={1}
          step={1}
          value={nightsText}
          onChange={(e) => {
            setNightsText(e.target.value);
            if (problem?.field === "nights") setProblem(null);
          }}
          className="w-24"
          aria-invalid={problem?.field === "nights" ? true : undefined}
          aria-describedby={problem?.field === "nights" ? `${id}-nights-error` : undefined}
        />
        {problem?.field === "nights" ? (
          <p id={`${id}-nights-error`} className="text-sm text-attention" role="alert">
            {problem.text}
          </p>
        ) : null}
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-description`}>Description</Label>
        <Textarea
          id={`${id}-description`}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={3}
          aria-describedby={`${id}-description-hint`}
        />
        {/* A place the trip already has keeps its own description (decision 48). */}
        <p id={`${id}-description-hint`} className="text-sm text-muted-foreground">
          Only used when the place is new to this trip.
        </p>
      </div>

      {otherError ? (
        <p className="text-sm text-attention" role="alert">
          {otherError}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? "Adding…" : "Add stop"}
        </Button>
      </div>
    </form>
  );
}
