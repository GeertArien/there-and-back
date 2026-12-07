import { useId, useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SHEET_CLASSES } from "@/components/ui/sheet";
import { PlaceChoices, usePlaceStep } from "@/components/stop/PlaceChoices";
import { ApiError, errorMessage } from "@/lib/api";
import { notFoundText, placeNotFound } from "@/lib/places";
import { createPlaceMutation } from "@/lib/queries/places";
import type { PlaceMatch } from "@/lib/stop-types";

/** The id of the place the trip already has, when create_place refused for that reason. */
export function existingPlaceId(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.code !== "conflict") return null;
  const placeId = (error.details as { placeId?: unknown } | undefined)?.placeId;
  return typeof placeId === "string" ? placeId : null;
}

/**
 * Adds a place to the trip without putting it in an itinerary, to collect
 * it for later (create_place): a name, looked up as for a stop, and an
 * optional country. A place the trip already has is not added twice: the
 * sheet hands its id to `onExisting`, which opens it.
 */
export function AddPlaceSheet({
  open,
  onOpenChange,
  tripId,
  onAdded,
  onExisting,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tripId: string;
  onAdded: (placeId: string) => void;
  onExisting: (placeId: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={SHEET_CLASSES}>
        <div className="flex flex-col gap-1.5 pr-8">
          <DialogTitle className="font-display text-xl font-normal">Add a place</DialogTitle>
          <DialogDescription>To keep for later; it can go into an itinerary when you want.</DialogDescription>
        </div>
        {open ? <AddPlaceForm tripId={tripId} onAdded={onAdded} onExisting={onExisting} onCancel={() => onOpenChange(false)} /> : null}
      </DialogContent>
    </Dialog>
  );
}

const COUNTRY = /^[A-Za-z]{2}$/;

function AddPlaceForm({
  tripId,
  onAdded,
  onExisting,
  onCancel,
}: {
  tripId: string;
  onAdded: (placeId: string) => void;
  onExisting: (placeId: string) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [name, setName] = useState("");
  const [country, setCountry] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const place = usePlaceStep();
  const add = useMutation({
    ...createPlaceMutation,
    onSuccess: async (...args) => {
      await createPlaceMutation.onSuccess?.(...args);
      onAdded(args[0].place.id);
    },
    onError: (error) => {
      const existing = existingPlaceId(error);
      if (existing) onExisting(existing);
    },
  });

  const missing = placeNotFound(add.error);
  const nameError = problem ?? (missing !== null && missing === name.trim() ? notFoundText(missing) : null);
  const otherError = add.error && missing === null && !existingPlaceId(add.error) ? errorMessage(add.error) : null;
  const busy = add.isPending || place.looking;

  const send = (coords: { lat?: number; lon?: number }) =>
    add.mutate({
      tripId,
      input: { name: name.trim(), ...(country.trim() ? { country: country.trim().toUpperCase() } : {}), ...coords },
    });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setProblem("Give the place a name.");
    if (country.trim() && !COUNTRY.test(country.trim())) return setProblem("Use a two-letter country code, e.g. GB.");
    setProblem(null);
    add.reset();
    const coords = await place.check(name.trim(), country.trim() || undefined);
    if (coords) send(coords);
  };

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
              setProblem(null);
            }}
            placeholder="York"
            autoComplete="off"
            autoFocus
            aria-invalid={nameError ? true : undefined}
            aria-describedby={nameError ? `${id}-name-error` : `${id}-hint`}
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
          />
        </div>
      </div>
      {nameError ? (
        <p id={`${id}-name-error`} className="-mt-2 text-sm text-attention" role="alert">
          {nameError}
        </p>
      ) : (
        <p id={`${id}-hint`} className="-mt-2 text-sm text-muted-foreground">
          The country is optional; a two-letter code helps find the place.
        </p>
      )}
      {place.choices ? (
        <PlaceChoices
          name={place.choices.name}
          places={place.choices.places}
          disabled={busy}
          onPick={(p: PlaceMatch) => send(place.coordinatesOf(p))}
        />
      ) : null}
      {otherError ? (
        <p className="text-sm text-attention" role="alert">
          {otherError}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? "Adding…" : "Add place"}
        </Button>
      </div>
    </form>
  );
}
