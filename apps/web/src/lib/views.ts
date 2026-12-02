// The trip's views ("Views, not steps"): each is a way of looking at the same
// trip, reached from the switcher in the trip header. A new view (Stays,
// later) is one more entry here plus its route in App.tsx.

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
      { path: "compare", label: "Compare" },
      { path: "mix", label: "Mix" },
    ],
  },
];

/** Settings → AI: a page of its own, outside any trip (the AI is the server's, not a trip's). */
export const AI_SETTINGS_PATH = "/settings/ai";

export const tripPath = (tripId: string, view = VIEWS[0]!.path, section?: string) =>
  `/trips/${encodeURIComponent(tripId)}/${view}${section ? `/${section}` : ""}`;
