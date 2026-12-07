import { Link } from "react-router";
import { ChevronRight } from "lucide-react";
import { legInShort, type TransportMode } from "@/lib/travel";
import type { Leg } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * A quiet line between two points of a route: "→ 2 h 58 driving · 237 km",
 * and when the leg has a ferry or the car shuttle train, "+ car shuttle
 * train 35 min" after it (kept whole, so on a narrow screen it moves to the
 * next line as one piece). The words come from lib/travel.ts. While the
 * server has not routed a new pair yet (a move on its way), the line says so
 * with an ellipsis. With `href` (reading, and the leg is the server's) the
 * whole line opens the leg's page, with a small chevron saying so; it keeps
 * the same quiet weight.
 */
export function LegLine({
  leg,
  from,
  to,
  transportMode,
  quiet = false,
  editing = false,
  href,
  linkState,
}: {
  leg: Leg | undefined;
  from: string;
  to: string;
  transportMode: TransportMode;
  /** A stop is held: the legs no longer match the order on screen. */
  quiet?: boolean;
  /** Indented like the names, which make room for their handles while editing. */
  editing?: boolean;
  href?: string;
  linkState?: unknown;
}) {
  const text = leg ? legInShort(leg, transportMode) : { main: "…", crossings: null };
  // The chevron rides on the last piece, so when the crossing wraps onto a
  // second line the chevron follows the text instead of the far edge.
  const chevron = href ? (
    <ChevronRight className="ml-2 inline size-4 align-[-3px] opacity-60 group-hover:opacity-100" aria-hidden />
  ) : null;
  const content = (
    <>
      <span aria-hidden>→</span>
      <span className="sr-only">
        {transportMode === "bicycle" ? "Ride" : "Drive"} from {from} to {to}:
      </span>
      {/* Inline blocks: each piece stays whole and the line may break between them. */}
      <span>
        <span className="mr-2 inline-block whitespace-nowrap last:mr-0">
          {text.main}
          {text.crossings ? null : chevron}
        </span>
        {text.crossings ? (
          <span className="inline-block whitespace-nowrap">
            {text.crossings}
            {chevron}
          </span>
        ) : null}
      </span>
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
      </Link>
    );
  }
  return <p className={cn(line, editing && "pl-9", quiet && "opacity-0")}>{content}</p>;
}
