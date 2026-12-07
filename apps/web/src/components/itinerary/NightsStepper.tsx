import { Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * − 2 +, in the place where the row shows "2 nights" while not editing, so
 * the figure stays where the eye expects it. Each tap changes the count at
 * once; the page sends it once the taps pause (lib/nights-batcher.ts). Never
 * below one night.
 */
export function NightsStepper({
  placeName,
  value,
  pending,
  onStep,
}: {
  placeName: string;
  value: number;
  /** Taps not yet confirmed by the server: the count is shown a little quieter. */
  pending: boolean;
  onStep: (delta: 1 | -1) => void;
}) {
  return (
    <div role="group" aria-label={`Nights in ${placeName}`} className="flex shrink-0 items-center">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="text-muted-foreground"
        aria-label={`One night less in ${placeName}`}
        disabled={value <= 1}
        onClick={() => onStep(-1)}
      >
        <Minus />
      </Button>
      <span
        className={cn("min-w-6 text-center text-[17px] tabular-nums", pending && "text-muted-foreground")}
        aria-live="polite"
        aria-atomic="true"
      >
        {value}
        <span className="sr-only"> {value === 1 ? "night" : "nights"}</span>
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="text-muted-foreground"
        aria-label={`One night more in ${placeName}`}
        onClick={() => onStep(1)}
      >
        <Plus />
      </Button>
    </div>
  );
}
