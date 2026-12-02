import { useId, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { SHEET_CLASSES } from "@/components/SettingsSheet";

export interface MoveTarget {
  id: string;
  name: string;
  /** Its stops' names, in the order shown. */
  stopNames: string[];
}

const SELECT =
  "h-11 w-full rounded-md border border-input bg-card px-3 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring";

/**
 * "Move to…": the stop into another itinerary, at the end or before one of
 * its stops. The way to mix itineraries without dragging.
 */
export function MoveToDialog({
  open,
  onOpenChange,
  placeName,
  targets,
  onMove,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  placeName: string;
  targets: MoveTarget[];
  onMove: (target: MoveTarget, position: number) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={SHEET_CLASSES}>
        <div className="flex flex-col gap-1.5 pr-8">
          <DialogTitle className="font-display text-xl font-normal">Move {placeName} to…</DialogTitle>
          <DialogDescription>Another itinerary. The stop keeps its ideas.</DialogDescription>
        </div>
        {open && targets.length > 0 ? (
          <MoveToForm
            targets={targets}
            onCancel={() => onOpenChange(false)}
            onMove={(target, position) => {
              onMove(target, position);
              onOpenChange(false);
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function MoveToForm({
  targets,
  onCancel,
  onMove,
}: {
  targets: MoveTarget[];
  onCancel: () => void;
  onMove: (target: MoveTarget, position: number) => void;
}) {
  const id = useId();
  const [targetId, setTargetId] = useState(targets[0]!.id);
  const target = targets.find((t) => t.id === targetId) ?? targets[0]!;
  // "end" or the index of the stop it goes before.
  const [place, setPlace] = useState("end");
  const position = place === "end" ? target.stopNames.length : Number(place);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    onMove(target, position);
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-itinerary`}>Itinerary</Label>
        <select
          id={`${id}-itinerary`}
          className={SELECT}
          value={targetId}
          onChange={(e) => {
            setTargetId(e.target.value);
            setPlace("end");
          }}
        >
          {targets.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-place`}>Where</Label>
        <select id={`${id}-place`} className={SELECT} value={place} onChange={(e) => setPlace(e.target.value)}>
          <option value="end">At the end</option>
          {target.stopNames.map((name, i) => (
            <option key={`${i}-${name}`} value={String(i)}>
              Before {name}
            </option>
          ))}
        </select>
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit">Move</Button>
      </div>
    </form>
  );
}
