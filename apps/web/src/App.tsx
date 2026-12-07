import { lazy, Suspense } from "react";
import { Link, Navigate, Route, Routes } from "react-router";
import { AI_SETTINGS_PATH, SETTINGS_PATH } from "@/lib/settings-nav";
import { FirstRunSheet } from "@/components/FirstRunSheet";
import { Toaster } from "@/components/ui/toaster";
import { buttonVariants } from "@/components/ui/button";
import { TripShell } from "@/screens/TripShell";
import { TripsScreen } from "@/screens/TripsScreen";
import { BriefSection } from "@/screens/route/BriefSection";
import { RouteView } from "@/screens/route/RouteView";

// The first screens (the trips, a trip's brief) load with the app; the rest
// loads when first opened: Compare with its maps (Leaflet), Mix with drag
// and drop (dnd-kit), the stop pages. The boundary that waits for them is
// in TripShell, around the page: navigations run as transitions, so a page
// that is still loading keeps the previous one on screen instead of showing
// a fallback.
const CompareSection = lazy(() => import("@/screens/route/CompareSection").then((m) => ({ default: m.CompareSection })));
const MixSection = lazy(() => import("@/screens/route/MixSection").then((m) => ({ default: m.MixSection })));
const StopScreen = lazy(() => import("@/screens/stop/StopScreen").then((m) => ({ default: m.StopScreen })));
const BookAheadScreen = lazy(() => import("@/screens/stop/BookAheadScreen").then((m) => ({ default: m.BookAheadScreen })));
const SettingsScreen = lazy(() => import("@/screens/SettingsScreen").then((m) => ({ default: m.SettingsScreen })));

/**
 * The screens. Every view of a trip lives under /trips/:tripId/<view>, and
 * each view's sections under it (lib/views.ts), so a reload or a shared link
 * lands where it was.
 */
export function App() {
  return (
    <>
      <Routes>
        <Route path="/" element={<TripsScreen redirectSingle />} />
        <Route path="/trips" element={<TripsScreen />} />
        <Route path="/trips/:tripId" element={<TripShell />}>
          <Route index element={<Navigate to="route/brief" replace />} />
          <Route path="route" element={<RouteView />}>
            <Route index element={<Navigate to="brief" replace />} />
            <Route path="brief" element={<BriefSection />} />
            <Route path="compare" element={<CompareSection />} />
            <Route path="mix" element={<MixSection />} />
          </Route>
          <Route path="route/stops/:stopId" element={<StopScreen />} />
          <Route path="route/itineraries/:itineraryId/book-ahead" element={<BookAheadScreen />} />
        </Route>
        {/* One page; /settings/ai opens it at the AI section. */}
        <Route
          path={SETTINGS_PATH}
          element={
            <Suspense fallback={null}>
              <SettingsScreen />
            </Suspense>
          }
        />
        <Route
          path={AI_SETTINGS_PATH}
          element={
            <Suspense fallback={null}>
              <SettingsScreen section="ai" />
            </Suspense>
          }
        />
        <Route path="*" element={<NotFound />} />
      </Routes>
      <FirstRunSheet />
      <Toaster />
    </>
  );
}

function NotFound() {
  return (
    <main className="mx-auto flex w-full max-w-xl flex-col items-start gap-4 px-5 pt-10">
      <h1 className="font-display text-2xl">Nothing here</h1>
      <Link to="/trips" className={buttonVariants({ variant: "outline" })}>
        All trips
      </Link>
    </main>
  );
}
