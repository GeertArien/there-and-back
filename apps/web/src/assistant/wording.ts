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
  list_changes: "Looking at recent changes…",
  undo_last_change: "Undoing a change…",
  find_place: "Looking up a place…",
  web_search: "Searching the web…",
};

/** While the model writes, between tools. */
export const THINKING = "Thinking…";

/** The line for a running tool; a tool this app does not know yet still gets a plain one. */
export function toolWording(name: string): string {
  return Object.hasOwn(TOOL_WORDING, name) ? TOOL_WORDING[name]! : "Working…";
}
