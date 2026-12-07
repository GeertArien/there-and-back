import { useId, useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { SHEET_CLASSES } from "@/components/ui/sheet";
import { errorMessage } from "@/lib/api";
import { notFoundText } from "@/lib/places";
import { updatePlaceMutation } from "@/lib/queries/stops";
import type { PlaceMatch, PlacePatch } from "@/lib/stop-types";
import type { StopView } from "@/lib/types";
import { PlaceChoices, usePlaceStep } from "./PlaceChoices";

/**
 * The name and description of a stop's place, in a sheet (update_place).
 * A new name is looked up first and the place moves to what is found; a
 * name that cannot be found is said next to the name, and nothing changes.
 * The place is shared by every itinerary that uses it (decision 48); the
 * Places screens will say so, this sheet does not yet.
 */
export function EditStopSheet({
  open,
  onOpenChange,
  tripId,
  stop,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tripId: string;
  stop: StopView | null;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={SHEET_CLASSES}>
        <div className="flex flex-col gap-1.5 pr-8">
          <DialogTitle className="font-display text-xl font-normal">{stop ? stop.placeName : "Stop"}</DialogTitle>
          <DialogDescription>Where you sleep, and its description.</DialogDescription>
        </div>
        {open && stop ? <EditStopForm tripId={tripId} stop={stop} onDone={() => onOpenChange(false)} /> : null}
      </DialogContent>
    </Dialog>
  );
}

const COUNTRY = /^[A-Za-z]{2}$/;

function EditStopForm({ tripId, stop, onDone }: { tripId: string; stop: StopView; onDone: () => void }) {
  const id = useId();
  const [name, setName] = useState(stop.placeName);
  const [country, setCountry] = useState("");
  const [description, setDescription] = useState(stop.description);
  const [problem, setProblem] = useState<string | null>(null);
  const place = usePlaceStep();
  const save = useMutation({
    ...updatePlaceMutation,
    onSuccess: async (...args) => {
      await updatePlaceMutation.onSuccess?.(...args);
      onDone();
    },
  });

  const nameError = problem;
  const otherError = save.error ? errorMessage(save.error) : null;
  const busy = save.isPending || place.looking;
  const renamed = name.trim() !== stop.placeName;

  const send = (coords: { lat?: number; lon?: number }) => {
    const patch: PlacePatch = {
      ...(renamed ? { name: name.trim(), ...coords } : {}),
      ...(description !== stop.description ? { description } : {}),
    };
    if (Object.keys(patch).length === 0) return onDone();
    save.mutate({ tripId, placeId: stop.placeId, placeName: stop.placeName, patch });
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setProblem("Give the place where you sleep.");
    if (renamed && country.trim() && !COUNTRY.test(country.trim())) {
      return setProblem("Use a two-letter country code, e.g. GB.");
    }
    setProblem(null);
    save.reset();
    if (!renamed) return send({});
    const found = await place.locate(name.trim(), country.trim() || undefined);
    if (found === "none") return setProblem(notFoundText(name.trim()));
    if (found) send(found);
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
            autoComplete="off"
            aria-invalid={nameError ? true : undefined}
            aria-describedby={nameError ? `${id}-name-error` : undefined}
          />
        </div>
        {renamed ? (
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
        ) : null}
      </div>
      {nameError ? (
        <p id={`${id}-name-error`} className="-mt-2 text-sm text-attention" role="alert">
          {nameError}
        </p>
      ) : renamed ? (
        <p className="-mt-2 text-sm text-muted-foreground">The new name is looked up again; the country is optional.</p>
      ) : null}
      {place.choices ? (
        <PlaceChoices
          name={place.choices.name}
          places={place.choices.places}
          disabled={busy}
          onPick={(p: PlaceMatch) => send(place.coordinatesOf(p))}
        />
      ) : null}

      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-description`}>Description</Label>
        <Textarea
          id={`${id}-description`}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={5}
          autoFocus
        />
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
          {busy ? "Saving…" : "Save"}
        </Button>
      </div>
    </form>
  );
}
