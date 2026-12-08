// The Settings page sits outside any trip (name and token are this device's,
// the AI is the server's), so it remembers where it was opened from: the
// links to it carry that place in the history state, and its back link
// returns there.

export const SETTINGS_PATH = "/settings";
/** The Settings page, scrolled to its AI section. */
export const AI_SETTINGS_PATH = "/settings/ai";
/** The Settings page, scrolled to its Tool servers section. */
export const TOOL_SETTINGS_PATH = "/settings/tools";

/** What a link to Settings puts in the history state. */
export interface SettingsFrom {
  from: string;
}

/** The state for a link to Settings from the page at `location`. */
export function settingsFrom(location: { pathname: string; search: string }): SettingsFrom {
  return { from: location.pathname + location.search };
}

/**
 * Where Settings' back link goes: the page it was opened from, or the trips
 * on a direct visit. Only a path inside the app counts, never another
 * Settings address (that would go round in a circle).
 */
export function settingsBackTo(state: unknown): string {
  const from = (state as Partial<SettingsFrom> | null)?.from;
  if (typeof from !== "string" || !from.startsWith("/") || from.startsWith("//")) return "/trips";
  if (from === SETTINGS_PATH || from.startsWith(`${SETTINGS_PATH}/`)) return "/trips";
  return from;
}
