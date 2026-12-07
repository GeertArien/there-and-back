import { Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * A quiet star after a place's name where the star cannot be changed (an
 * itinerary's stops): the two of you liked this place. Nothing when not
 * starred.
 */
export function StarMark({ starred, className }: { starred: boolean; className?: string }) {
  if (!starred) return null;
  return (
    <span className={cn("inline-flex shrink-0 text-tint", className)}>
      <Star className="size-3.5 fill-current" aria-hidden />
      <span className="sr-only">(starred)</span>
    </span>
  );
}

/**
 * The star as a toggle, where it can be changed (the Places list, a place's
 * page). Its name says what a press does; `aria-pressed` says the state.
 */
export function StarToggle({
  name,
  starred,
  disabled,
  onToggle,
  className,
}: {
  name: string;
  starred: boolean;
  disabled?: boolean;
  onToggle: () => void;
  className?: string;
}) {
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={`Star ${name}`}
      aria-pressed={starred}
      disabled={disabled}
      onClick={onToggle}
      className={cn(starred ? "text-tint hover:text-tint" : "text-muted-foreground", className)}
    >
      <Star className={cn("size-5", starred && "fill-current")} />
    </Button>
  );
}
