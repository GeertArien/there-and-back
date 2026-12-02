import { Link, Navigate, Route, Routes } from "react-router";
import { SettingsSheet } from "@/components/SettingsSheet";
import { Toaster } from "@/components/ui/toaster";
import { buttonVariants } from "@/components/ui/button";
import { TripShell } from "@/screens/TripShell";
import { TripsScreen } from "@/screens/TripsScreen";
import { BriefSection } from "@/screens/route/BriefSection";
import { CompareSection } from "@/screens/route/CompareSection";
import { MixSection } from "@/screens/route/MixSection";
import { RouteView } from "@/screens/route/RouteView";
import { BookAheadScreen } from "@/screens/stop/BookAheadScreen";
import { StopScreen } from "@/screens/stop/StopScreen";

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
        <Route path="*" element={<NotFound />} />
      </Routes>
      <SettingsSheet />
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
