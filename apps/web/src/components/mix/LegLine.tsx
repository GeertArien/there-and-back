import { distanceKm, duration } from "@/lib/format";
import type { Leg } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * A quiet line between two points of a route: "→ 2 h 10 · 140 km". The
 * figures come from the server; while it has not routed a new pair yet (a
 * move on its way), the line says so with an ellipsis.
 */
export function LegLine({
  leg,
  from,
  to,
  travel,
  quiet = false,
}: {
  leg: Leg | undefined;
  from: string;
  to: string;
  travel: "Drive" | "Ride";
  quiet?: boolean;
}) {
  const text = !leg
    ? "…"
    : leg.durationMinutes === null && leg.distanceKm === null
      ? "no route known"
      : `${duration(leg.durationMinutes)} · ${distanceKm(leg.distanceKm)}`;
  return (
    <p
      className={cn(
        "flex min-h-7 items-center gap-1.5 pl-2 text-sm text-muted-foreground tabular-nums transition-opacity",
        quiet && "opacity-0",
      )}
    >
      <span aria-hidden>→</span>
      <span className="sr-only">
        {travel} from {from} to {to}:
      </span>
      <span>{text}</span>
    </p>
  );
}
