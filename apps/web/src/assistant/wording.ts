// What the chat says while a tool runs: plain words, never the tool's name.
// One line per tool in core's registry; a test fails when a tool is added to
// the registry without a line here.

export const TOOL_WORDING: Readonly<Record<string, string>> = {
  list_trips: "Looking at the trips…",
  create_trip: "Creating a trip…",
  get_trip: "Looking at the trip…",
  update_brief: "Updating the brief…",
  list_itineraries: "Looking at the itineraries…",
  create_itinerary: "Creating an itinerary…",
  get_itinerary: "Working out the route…",
  update_itinerary: "Renaming an itinerary…",
  copy_itinerary: "Copying an itinerary…",
  choose_itinerary: "Choosing an itinerary…",
  delete_itinerary: "Deleting an itinerary…",
  add_stop: "Adding a stop…",
  update_stop: "Changing a stop…",
  move_stop: "Moving a stop…",
  remove_stop: "Removing a stop…",
  add_idea: "Adding an idea…",
  update_idea: "Changing an idea…",
  remove_idea: "Removing an idea…",
  list_places: "Looking at the places…",
  get_place: "Looking at a place…",
  create_place: "Adding a place…",
  update_place: "Changing a place…",
  delete_place: "Deleting a place…",
  add_place_comment: "Adding a comment…",
  update_place_comment: "Changing a comment…",
  remove_place_comment: "Removing a comment…",
  list_changes: "Looking at recent changes…",
  undo_last_change: "Undoing a change…",
  list_trip_members: "Looking at who the trip is shared with…",
  share_trip: "Sharing the trip…",
  unshare_trip: "Unsharing the trip…",
  leave_trip: "Leaving the trip…",
  list_users: "Looking at who uses the app…",
  find_place: "Looking up a place…",
  web_search: "Searching the web…",
};

/** While the model writes, between tools. */
export const THINKING = "Thinking…";

/** The line for a running tool; a tool this app does not know yet still gets a plain one. */
export function toolWording(name: string): string {
  return Object.hasOwn(TOOL_WORDING, name) ? TOOL_WORDING[name]! : "Working…";
}
