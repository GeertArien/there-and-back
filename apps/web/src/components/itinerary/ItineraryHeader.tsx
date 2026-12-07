import { Link } from "react-router";
import { Check, Copy, MoreHorizontal, Pencil, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TEXT_LINK, type ItineraryCardActions } from "@/components/ItineraryCard";
import type { ItineraryView } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * The top of an itinerary's page, in the words of its card on Itineraries: whether
 * it is the chosen route, its name and theme, the card's menu (Copy, Rename,
 * Delete), Choose, and "To book ahead" when something is.
 */
export function ItineraryHeader({
  itinerary,
  busy,
  actions,
  bookAheadHref,
  linkState,
}: {
  itinerary: ItineraryView;
  busy: boolean;
  actions: ItineraryCardActions;
  /** Left out where there is no router (tests). */
  bookAheadHref?: string;
  linkState?: unknown;
}) {
  const bookAhead =
    bookAheadHref && itinerary.summary.bookAhead.length > 0 ? (
      <Link to={bookAheadHref} state={linkState} className={cn(TEXT_LINK, "flex min-h-11 items-center font-normal")}>
        To book ahead
      </Link>
    ) : null;

  return (
    <header className="flex flex-col gap-4">
      <div className="flex items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          {itinerary.chosen ? (
            <p className="flex items-center gap-1.5 text-sm font-medium text-tint">
              <Check className="size-4" aria-hidden />
              Chosen
            </p>
          ) : null}
          <h2 className="font-display text-3xl leading-tight wrap-anywhere">{itinerary.name}</h2>
          {itinerary.theme ? <p className="leading-relaxed text-muted-foreground">{itinerary.theme}</p> : null}
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="-mr-3 text-muted-foreground"
              aria-label={`Actions for ${itinerary.name}`}
              disabled={busy}
            >
              <MoreHorizontal className="size-5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={actions.onCopy}>
              <Copy /> Copy
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={actions.onRename}>
              <Pencil /> Rename
            </DropdownMenuItem>
            {itinerary.chosen ? (
              <DropdownMenuItem onSelect={() => actions.onChoose(false)}>
                <X /> Unchoose
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={actions.onDelete}>
              <Trash2 className="text-destructive" /> Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {itinerary.chosen ? (
        <div className="-my-1 flex flex-wrap items-center gap-x-5">
          <p className="text-muted-foreground">This is the route you will travel.</p>
          {bookAhead}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <Button variant="outline" onClick={() => actions.onChoose(true)} disabled={busy}>
            Choose this route
          </Button>
          {bookAhead}
        </div>
      )}
    </header>
  );
}
