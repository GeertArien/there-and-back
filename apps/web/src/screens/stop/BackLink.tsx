import { Link, useLocation, useNavigate } from "react-router";
import { ChevronLeft } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { backTarget } from "@/lib/stop-paths";
import { cn } from "@/lib/utils";

/**
 * Back to where this page was opened from (Itineraries, Places, an itinerary's page,
 * another stop), else to Itineraries. Opened from within the app, it goes back in
 * history, so the page it returns to keeps its own way back (stop → stop →
 * itinerary → Itineraries).
 */
export function BackLink({ tripId, fallback }: { tripId: string; fallback?: { to: string; label: string } }) {
  const location = useLocation();
  const navigate = useNavigate();
  const back = backTarget(tripId, location.state, fallback);
  const cameFromApp = typeof (location.state as { from?: unknown } | null)?.from === "string";
  return (
    <Link
      to={back.to}
      onClick={(e) => {
        // React Router numbers its history entries; 0 is the first page of this visit.
        const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
        if (cameFromApp && idx > 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
          e.preventDefault();
          void navigate(-1);
        }
      }}
      className={cn(buttonVariants({ variant: "ghost" }), "-ml-3 max-w-full self-start px-2 text-muted-foreground")}
    >
      <ChevronLeft className="size-5" />
      <span className="min-w-0 truncate">{back.label}</span>
    </Link>
  );
}
