import { Suspense, useEffect } from "react";
import { Link, NavLink, Outlet, useLocation, useParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, Settings } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { AssistantSlot } from "@/components/AssistantSlot";
import { assistantPanel } from "@/assistant/panel-store";
import { LoadState } from "@/components/LoadState";
import { ApiError } from "@/lib/api";
import { PAGE_PADDING, PAGE_WIDTH } from "@/lib/layout";
import { useLiveUpdates } from "@/lib/live";
import { tripQuery } from "@/lib/queries/trips";
import { SETTINGS_PATH, settingsFrom } from "@/lib/settings-nav";
import { authStore } from "@/lib/stores/auth";
import { useStore } from "@/lib/stores/store";
import { cn } from "@/lib/utils";
import { VIEWS, showViewTabs, tripPath, type TripViewDef } from "@/lib/views";

/**
 * Every page of one trip: the header (back to the trips, the title, the
 * assistant's slot, settings), the view tabs once there is more than one
 * view, and the view below. Keeps the trip live while shown (lib/live.ts).
 *
 * On a wide window (lg) the assistant is docked on the right instead of
 * covering the page; the page makes room for it, and its own columns follow
 * the width that is left (lib/layout.ts).
 */
export function TripShell() {
  const { tripId = "" } = useParams();
  const location = useLocation();
  useLiveUpdates(tripId);
  const trip = useQuery(tripQuery(tripId));
  // In a store, not here: a page can open it too ("Ask the assistant about Bath").
  const assistantOpen = useStore(assistantPanel, (s) => s.open);
  const setAssistantOpen = (open: boolean) => assistantPanel.setOpen(open);
  // Leaving the trip closes it, as when it lived in this component.
  useEffect(() => () => assistantPanel.setOpen(false), []);
  const tabs = showViewTabs(VIEWS);

  const missing = trip.error instanceof ApiError && trip.error.code === "not_found";
  // Signed in, a trip of someone else's answers 404 too (decision 51).
  const signedIn = useStore(authStore, (s) => s.mode === "oidc");

  return (
    <div
      className={cn(
        "flex min-h-dvh flex-col transition-[padding] duration-200",
        // The header's height (h-14 and its border, plus the view tabs' h-11
        // while they show), for what sticks right under it: the itinerary
        // page's "Done", a map beside a list.
        tabs
          ? "[--trip-header-height:calc(6.3125rem+env(safe-area-inset-top))]"
          : "[--trip-header-height:calc(3.5625rem+env(safe-area-inset-top))]",
        // Room for the assistant, which docks on the right from lg up (AssistantPanel).
        assistantOpen && "lg:pr-[26rem]",
      )}
    >
      <header className="sticky top-0 z-30 border-b bg-background/95 pt-[env(safe-area-inset-top)] backdrop-blur supports-[backdrop-filter]:bg-background/80">
        <div className={cn("mx-auto flex h-14 w-full items-center gap-1 px-2 md:px-5", PAGE_WIDTH)}>
          <Link to="/trips" aria-label="All trips" className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "text-muted-foreground")}>
            <ChevronLeft className="size-5" />
          </Link>
          <h1 className="min-w-0 flex-1 truncate font-display text-xl md:text-2xl">{trip.data?.title ?? ""}</h1>
          <AssistantSlot tripId={tripId} open={assistantOpen} onOpenChange={setAssistantOpen} />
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

      {/* A container for the pages' container queries: their columns follow the page's width, not the window's. */}
      <main className={cn("@container mx-auto flex w-full flex-1 flex-col pt-5 pb-24 md:pt-8", PAGE_WIDTH, PAGE_PADDING)}>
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

/**
 * The trip's views as tabs (lib/views.ts). Nothing while there is only one
 * view (Route): a single tab takes room and reads as out of place. The URLs
 * keep the view's segment, so a second view only needs its entry and route.
 */
export function ViewSwitcher({ tripId, views = VIEWS }: { tripId: string; views?: TripViewDef[] }) {
  if (!showViewTabs(views)) return null;
  return (
    <nav aria-label="Views" className={cn("mx-auto flex w-full gap-6", PAGE_WIDTH, PAGE_PADDING)}>
      {views.map((view) => (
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
