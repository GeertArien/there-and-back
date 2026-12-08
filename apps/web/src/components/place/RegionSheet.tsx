import { useId, useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SHEET_CLASSES } from "@/components/ui/sheet";
import { errorMessage } from "@/lib/api";
import { regionMutation } from "@/lib/queries/places";

const MAX = 80;

/**
 * The group a place is listed under in Places (decision 56). It comes from
 * the lookup; typed here it is any name ("Cotswolds" is a fine group) and
 * stays until the place moves. "Look it up again" gives it back to the
 * lookup.
 */
export function RegionSheet({
  open,
  onOpenChange,
  tripId,
  place,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tripId: string;
  place: { id: string; name: string; region: string };
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={SHEET_CLASSES}>
        <div className="flex flex-col gap-1.5 pr-8">
          <DialogTitle className="font-display text-xl font-normal">Region of {place.name}</DialogTitle>
          <DialogDescription>Places are grouped by region in Places. Type any name, or let it be looked up.</DialogDescription>
        </div>
        {open ? <RegionForm tripId={tripId} place={place} onDone={() => onOpenChange(false)} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function RegionForm({ tripId, place, onDone }: { tripId: string; place: { id: string; name: string; region: string }; onDone: () => void }) {
  const id = useId();
  const [value, setValue] = useState(place.region);
  const save = useMutation({
    ...regionMutation,
    onSuccess: async (...args) => {
      await regionMutation.onSuccess?.(...args);
      onDone();
    },
  });
  const trimmed = value.trim();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!trimmed) return;
    if (trimmed === place.region) return onDone();
    save.mutate({ tripId, placeId: place.id, name: place.name, region: trimmed });
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <div className="flex flex-col gap-2">
        <Label htmlFor={id}>Region</Label>
        <Input
          id={id}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          maxLength={MAX}
          placeholder="Wales"
          autoComplete="off"
          autoFocus
        />
      </div>
      {save.error ? (
        <p className="text-sm text-attention" role="alert">
          {errorMessage(save.error)}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          className="mr-auto -ml-3 text-muted-foreground"
          disabled={save.isPending}
          onClick={() => save.mutate({ tripId, placeId: place.id, name: place.name, region: null })}
        >
          Look it up again
        </Button>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={!trimmed || save.isPending}>
          {save.isPending ? "Saving…" : "Save"}
        </Button>
      </div>
    </form>
  );
}
