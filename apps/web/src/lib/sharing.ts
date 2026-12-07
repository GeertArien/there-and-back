// Who a trip is shared with, in the plain sentences the trips list, the
// brief and the notices use (decision 51). Only sign-in mode has members;
// in single-user mode `members` is empty and every function here says
// nothing, so that mode looks exactly as before.
import type { MemberCompact, TripRole } from "@/lib/types";
import { tripPath } from "@/lib/views";

/** "Ann", "Ann and Bob", "Ann, Bob and Cleo". */
export function namesList(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** The trip's owner among its members, if the list has one. */
export const ownerOf = (members: MemberCompact[]): MemberCompact | undefined => members.find((m) => m.role === "owner");

/**
 * The quiet line on the trips list and the brief: "Shared with Bob" for
 * the owner, "Shared by Ann" for a member, null for a trip only its owner
 * sees (and always in single-user mode).
 */
export function sharingLine(trip: { role: TripRole | null; members: MemberCompact[] }): string | null {
  if (trip.role === null || trip.members.length < 2) return null;
  if (trip.role === "owner") {
    return `Shared with ${namesList(trip.members.filter((m) => m.role !== "owner").map((m) => m.displayName))}`;
  }
  const owner = ownerOf(trip.members);
  return owner ? `Shared by ${owner.displayName}` : "Shared with you";
}

/** What the trip and its owner were called, as far as this device knows. */
export interface KnownTrip {
  title?: string;
  ownerName?: string;
}

/** A trip's title in a sentence, quoted, e.g. "UK road trip". */
const quoted = (title: string) => `"${title}"`;

/**
 * The notice when a trip is no longer shared with me. `summary` is the
 * change's own summary from the per-user stream; without it (the trip's
 * stream says only that access ended, or a refetch found the trip gone)
 * the sentence does not guess who did it.
 */
export function revokedNotice(known: KnownTrip, summary?: string | null): string {
  const { title, ownerName } = known;
  if (summary && / left the trip$/.test(summary)) {
    return title ? `You left ${quoted(title)}.` : "You left a trip.";
  }
  if (summary && title && ownerName) return `${ownerName} stopped sharing ${quoted(title)} with you.`;
  return title ? `${quoted(title)} is no longer shared with you.` : "A trip is no longer shared with you.";
}

/** The notice when a trip has been shared with me. */
export function grantedNotice(known: KnownTrip): string {
  const { title, ownerName } = known;
  if (title && ownerName) return `${ownerName} shared ${quoted(title)} with you.`;
  if (title) return `${quoted(title)} is now shared with you.`;
  return "A trip was shared with you.";
}

/** The trip's title in a sentence, for the other notices and the dialogs. */
export { quoted as quotedTitle };

/** The trip's Sharing page, opened from the brief. */
export const sharingPath = (tripId: string) => tripPath(tripId, "route", "sharing");
