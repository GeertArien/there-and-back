import { Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { nights } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * − 2 nights +. Each tap changes the count at once; the screen sends it once
 * the taps pause (lib/nights-batcher.ts). Never below one night.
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
    <div role="group" aria-label={`Nights in ${placeName}`} className="-ml-3 flex items-center">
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
        className={cn("min-w-[4.5rem] text-center text-[15px] tabular-nums", pending && "text-muted-foreground")}
        aria-live="polite"
        aria-atomic="true"
      >
        {nights(value)}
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
