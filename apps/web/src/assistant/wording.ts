// What the chat says while a tool runs: plain words for the app's own tools.
// One line per tool in core's registry; a test fails when a tool is added to
// the registry without a line here. Tools from tool servers (Settings → Tool
// servers) are not known in advance, so they are named as their server
// names them, except the common web search and page reading ones.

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
  add_connection: "Adding a connection…",
  update_connection: "Changing a connection…",
  move_connection: "Moving a connection…",
  remove_connection: "Removing a connection…",
  add_idea: "Adding an idea…",
  update_idea: "Changing an idea…",
  remove_idea: "Removing an idea…",
  list_places: "Looking at the places…",
  get_place: "Looking at a place…",
  create_place: "Adding a place…",
  update_place: "Changing a place…",
  delete_place: "Deleting a place…",
  refresh_place_images: "Looking up pictures again…",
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
};

/** While the model writes, between tools. */
export const THINKING = "Thinking…";

// Core's issue-tool name rule (tool-servers/issue-tools.ts), repeated here so
// the bundle needs nothing of core's runtime; a test keeps the two in step.
const endsWithPart = (name: string, part: string) => new RegExp(`(?:^|[_.-])${part}$`).test(name);
const isIssueCreateName = (lower: string) =>
  !endsWithPart(lower, "sub_issue_write") && (endsWithPart(lower, "create_issue") || endsWithPart(lower, "issue_write"));
const isIssueSearchName = (lower: string) => endsWithPart(lower, "search_issues") || endsWithPart(lower, "list_issues");

/** The line for a running tool: the app's own, a tool server's, or a plain one. */
export function toolWording(name: string): string {
  if (Object.hasOwn(TOOL_WORDING, name)) return TOOL_WORDING[name]!;
  const lower = name.toLowerCase();
  if (lower.includes("web_search")) return "Searching the web…";
  // Feature requests filed as GitHub issues (decision 54); the same name rule as core's.
  if (isIssueCreateName(lower)) return "Filing a feature request…";
  if (isIssueSearchName(lower)) return "Checking existing requests…";
  if (lower.includes("url_read") || lower.includes("read_url") || lower.includes("fetch_url")) return "Reading a web page…";
  // Only names a tool server could give (letters, digits, _ and -); anything else is not shown.
  if (/^[A-Za-z0-9_-]{1,64}$/.test(name)) return `Using ${name}…`;
  return "Working…";
}
