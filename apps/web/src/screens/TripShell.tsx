import { Suspense } from "react";
import { Link, NavLink, Outlet, useLocation, useParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, Settings } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { AssistantSlot } from "@/components/AssistantSlot";
import { LoadState } from "@/components/LoadState";
import { ApiError } from "@/lib/api";
import { useLiveUpdates } from "@/lib/live";
import { tripQuery } from "@/lib/queries/trips";
import { SETTINGS_PATH, settingsFrom } from "@/lib/settings-nav";
import { authStore } from "@/lib/stores/auth";
import { useStore } from "@/lib/stores/store";
import { cn } from "@/lib/utils";
import { VIEWS, tripPath } from "@/lib/views";

/**
 * Every page of one trip: the header (back to the trips, the title, the
 * assistant's slot, settings), the view switcher, and the view below. Keeps
 * the trip live while shown (lib/live.ts).
 */
export function TripShell() {
  const { tripId = "" } = useParams();
  const location = useLocation();
  useLiveUpdates(tripId);
  const trip = useQuery(tripQuery(tripId));

  const missing = trip.error instanceof ApiError && trip.error.code === "not_found";
  // Signed in, a trip of someone else's answers 404 too (decision 51).
  const signedIn = useStore(authStore, (s) => s.mode === "oidc");

  return (
    // The header's height (h-14, the view switcher's h-11 and its border), for
    // bars that stick right under it (the itinerary page's "Done").
    <div className="flex min-h-dvh flex-col [--trip-header-height:calc(6.3125rem+env(safe-area-inset-top))]">
      <header className="sticky top-0 z-30 border-b bg-background/95 pt-[env(safe-area-inset-top)] backdrop-blur supports-[backdrop-filter]:bg-background/80">
        <div className="mx-auto flex h-14 w-full max-w-xl items-center gap-1 px-2">
          <Link to="/trips" aria-label="All trips" className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "text-muted-foreground")}>
            <ChevronLeft className="size-5" />
          </Link>
          <h1 className="min-w-0 flex-1 truncate font-display text-xl">{trip.data?.title ?? ""}</h1>
          <AssistantSlot tripId={tripId} />
          <Link
            to={SETTINGS_PATH}
            state={settingsFrom(location)}
            aria-label="Settings"
            className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "text-muted-foreground")}
          >
            <Settings className="size-5" />
          </Link>
        </div>
        <ViewSwitcher tripId={tripId} />
      </header>

      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col px-5 pt-5 pb-24">
        {missing ? (
          <div className="flex flex-col items-start gap-3 py-10">
            <p>{signedIn ? "This trip does not exist, or it is not shared with you." : "This trip does not exist (any more)."}</p>
            <Link to="/trips" className={buttonVariants({ variant: "outline" })}>
              All trips
            </Link>
          </div>
        ) : trip.data ? (
          // Pages load on demand (App.tsx). Moving between them is a
          // transition, which keeps the current page until the next is
          // ready; only landing straight on one (a reload, a shared link)
          // shows this empty fallback under the header for a moment. Empty
          // on purpose: a spinner for a few milliseconds would only flash.
          <Suspense fallback={null}>
            <Outlet />
          </Suspense>
        ) : (
          <LoadState query={trip} what="the trip" />
        )}
      </main>
    </div>
  );
}

/** The trip's views (lib/views.ts); one entry for now, Route. */
function ViewSwitcher({ tripId }: { tripId: string }) {
  return (
    <nav aria-label="Views" className="mx-auto flex w-full max-w-xl gap-6 px-5">
      {VIEWS.map((view) => (
        <NavLink
          key={view.path}
          to={tripPath(tripId, view.path)}
          className={({ isActive }) =>
            cn(
              "-mb-px flex h-11 min-w-11 items-center justify-center border-b-2 text-[15px] outline-none focus-visible:ring-2 focus-visible:ring-ring",
              isActive ? "border-foreground font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
            )
          }
        >
          {view.label}
        </NavLink>
      ))}
    </nav>
  );
}
