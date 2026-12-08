// The trip's views ("Views, not steps"): each is a way of looking at the same
// trip, reached from the tabs in the trip header. A new view (Stays, later)
// is one more entry here plus its route in App.tsx; the tabs appear by
// themselves once there are two.

export interface ViewSection {
  /** Path segment under the view, e.g. "brief". */
  path: string;
  label: string;
}

export interface TripViewDef {
  /** Path segment under /trips/:tripId, e.g. "route". */
  path: string;
  label: string;
  /** The view's own sections, shown as a segmented control; the first is the default. */
  sections: ViewSection[];
}

export const VIEWS: TripViewDef[] = [
  {
    path: "route",
    label: "Route",
    sections: [
      { path: "brief", label: "Brief" },
      { path: "itineraries", label: "Itineraries" },
      { path: "places", label: "Places" },
    ],
  },
];

/**
 * Whether the trip header shows the views as tabs: only when there is a
 * choice. With one view the tab bar would be a single tab that leads where
 * you already are (the owner: "a Route tab that seems out of place").
 */
export const showViewTabs = (views: readonly TripViewDef[]) => views.length > 1;

export const tripPath = (tripId: string, view = VIEWS[0]!.path, section?: string) =>
  `/trips/${encodeURIComponent(tripId)}/${view}${section ? `/${section}` : ""}`;
