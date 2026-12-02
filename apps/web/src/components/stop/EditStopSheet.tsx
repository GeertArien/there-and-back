import { useId, useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { SHEET_CLASSES } from "@/components/SettingsSheet";
import { errorMessage } from "@/lib/api";
import { notFoundText, placeNotFound } from "@/lib/places";
import { updateStopMutation } from "@/lib/queries/stops";
import type { PlaceMatch, StopPatch } from "@/lib/stop-types";
import type { StopView } from "@/lib/types";
import { PlaceChoices, usePlaceStep } from "./PlaceChoices";

/**
 * A stop's place name and its reason, in a sheet. A new name is looked up
 * again on the server (update_stop); one it cannot find is said next to the
 * name, and nothing changes.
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
          <DialogDescription>Where you sleep, and why this stop.</DialogDescription>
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
  const [reason, setReason] = useState(stop.reason);
  const [problem, setProblem] = useState<string | null>(null);
  const place = usePlaceStep();
  const save = useMutation({
    ...updateStopMutation,
    onSuccess: async (...args) => {
      await updateStopMutation.onSuccess?.(...args);
      onDone();
    },
  });

  const missing = placeNotFound(save.error);
  const nameError = problem ?? (missing !== null && missing === name.trim() ? notFoundText(missing) : null);
  const otherError = save.error && missing === null ? errorMessage(save.error) : null;
  const busy = save.isPending || place.looking;
  const renamed = name.trim() !== stop.placeName;

  const send = (coords: { lat?: number; lon?: number }) => {
    const patch: StopPatch = {
      ...(renamed ? { placeName: name.trim(), ...coords, ...(country.trim() ? { country: country.trim().toUpperCase() } : {}) } : {}),
      ...(reason !== stop.reason ? { reason } : {}),
    };
    if (Object.keys(patch).length === 0) return onDone();
    save.mutate({ tripId, stopId: stop.id, placeName: stop.placeName, patch });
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
        <Label htmlFor={`${id}-reason`}>Why this stop</Label>
        <Textarea id={`${id}-reason`} value={reason} onChange={(e) => setReason(e.target.value)} rows={5} autoFocus />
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
