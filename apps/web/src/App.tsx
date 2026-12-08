import { lazy, Suspense } from "react";
import { Link, Navigate, Route, Routes } from "react-router";
import { AI_SETTINGS_PATH, SETTINGS_PATH, TOOL_SETTINGS_PATH } from "@/lib/settings-nav";
import { AccessWatcher } from "@/components/AccessWatcher";
import { FirstRunSheet } from "@/components/FirstRunSheet";
import { Toaster } from "@/components/ui/toaster";
import { authStore } from "@/lib/stores/auth";
import { useStore } from "@/lib/stores/store";
import { SignInScreen } from "@/screens/SignInScreen";
import { buttonVariants } from "@/components/ui/button";
import { TripShell } from "@/screens/TripShell";
import { TripsScreen } from "@/screens/TripsScreen";
import { BriefSection } from "@/screens/route/BriefSection";
import { RouteView } from "@/screens/route/RouteView";

// The first screens (the trips, a trip's brief) load with the app; the rest
// loads when first opened: Itineraries with its maps (Leaflet), an
// itinerary's page with drag and drop (dnd-kit), Places, the stop and place
// pages. The boundary that waits for them is in TripShell, around the page:
// navigations run as transitions, so a page that is still loading keeps the
// previous one on screen instead of showing a fallback.
const ItinerariesSection = lazy(() =>
  import("@/screens/route/ItinerariesSection").then((m) => ({ default: m.ItinerariesSection })),
);
const PlacesSection = lazy(() => import("@/screens/route/PlacesSection").then((m) => ({ default: m.PlacesSection })));
const PlaceScreen = lazy(() => import("@/screens/place/PlaceScreen").then((m) => ({ default: m.PlaceScreen })));
const ItineraryScreen = lazy(() => import("@/screens/route/ItineraryScreen").then((m) => ({ default: m.ItineraryScreen })));
const LegScreen = lazy(() => import("@/screens/route/LegScreen").then((m) => ({ default: m.LegScreen })));
const StopScreen = lazy(() => import("@/screens/stop/StopScreen").then((m) => ({ default: m.StopScreen })));
const BookAheadScreen = lazy(() => import("@/screens/stop/BookAheadScreen").then((m) => ({ default: m.BookAheadScreen })));
const SharingScreen = lazy(() => import("@/screens/SharingScreen").then((m) => ({ default: m.SharingScreen })));
const SettingsScreen = lazy(() => import("@/screens/SettingsScreen").then((m) => ({ default: m.SettingsScreen })));

/**
 * The screens. Every view of a trip lives under /trips/:tripId/<view>, and
 * each view's sections under it (lib/views.ts), so a reload or a shared link
 * lands where it was.
 */
export function App() {
  // Who is using the app is known before anything loads (decision 51): a
  // server that signs people in shows the sign-in page until someone has.
  const auth = useStore(authStore);
  if (auth.mode === "unknown") return null;
  if (auth.mode === "oidc" && !auth.user) return <SignInScreen />;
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
            <Route path="itineraries" element={<ItinerariesSection />} />
            <Route path="places" element={<PlacesSection />} />
            {/* Itineraries was called Compare and then Options, and Mix was a section until the owner asked for it to go (decisions 46 and 49): old links land on Itineraries. */}
            <Route path="options" element={<Navigate to="../itineraries" replace />} />
            <Route path="compare" element={<Navigate to="../itineraries" replace />} />
            <Route path="mix" element={<Navigate to="../itineraries" replace />} />
          </Route>
          <Route path="route/places/:placeId" element={<PlaceScreen />} />
          <Route path="route/itineraries/:itineraryId" element={<ItineraryScreen />} />
          <Route path="route/itineraries/:itineraryId/legs/:legIndex" element={<LegScreen />} />
          <Route path="route/stops/:stopId" element={<StopScreen />} />
          <Route path="route/itineraries/:itineraryId/book-ahead" element={<BookAheadScreen />} />
          {/* Who the trip is shared with (sign-in mode); under Route, so its tab stays marked like the brief it is opened from. */}
          <Route path="route/sharing" element={<SharingScreen />} />
        </Route>
        {/* One page; /settings/ai and /settings/tools open it at that section. */}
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
        <Route
          path={TOOL_SETTINGS_PATH}
          element={
            <Suspense fallback={null}>
              <SettingsScreen section="tools" />
            </Suspense>
          }
        />
        <Route path="*" element={<NotFound />} />
      </Routes>
      <FirstRunSheet />
      {auth.mode === "oidc" ? <AccessWatcher /> : null}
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
