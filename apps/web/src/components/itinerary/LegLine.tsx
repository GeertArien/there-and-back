import { Link } from "react-router";
import { ChevronRight } from "lucide-react";
import { distanceKm, duration } from "@/lib/format";
import type { Leg } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * A quiet line between two points of a route: "→ 2 h 10 · 140 km". The
 * figures come from the server; while it has not routed a new pair yet (a
 * move on its way), the line says so with an ellipsis. With `href` (reading,
 * and the leg is the server's) the whole line opens the leg's page, with a
 * small chevron saying so; it keeps the same quiet weight.
 */
export function LegLine({
  leg,
  from,
  to,
  travel,
  quiet = false,
  editing = false,
  href,
  linkState,
}: {
  leg: Leg | undefined;
  from: string;
  to: string;
  travel: "Drive" | "Ride";
  /** A stop is held: the legs no longer match the order on screen. */
  quiet?: boolean;
  /** Indented like the names, which make room for their handles while editing. */
  editing?: boolean;
  href?: string;
  linkState?: unknown;
}) {
  const text = !leg
    ? "…"
    : leg.durationMinutes === null && leg.distanceKm === null
      ? "no route known"
      : `${duration(leg.durationMinutes)} · ${distanceKm(leg.distanceKm)}`;
  const content = (
    <>
      <span aria-hidden>→</span>
      <span className="sr-only">
        {travel} from {from} to {to}:
      </span>
      <span>{text}</span>
    </>
  );
  const line = "flex min-h-11 items-center gap-2 text-sm text-muted-foreground tabular-nums transition-opacity";
  if (href) {
    return (
      <Link
        to={href}
        state={linkState}
        className={cn(
          line,
          "group -mx-2 self-start rounded-md px-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
          quiet && "opacity-0",
        )}
      >
        {content}
        <ChevronRight className="size-4 opacity-60 group-hover:opacity-100" aria-hidden />
      </Link>
    );
  }
  return <p className={cn(line, editing && "pl-9", quiet && "opacity-0")}>{content}</p>;
}
