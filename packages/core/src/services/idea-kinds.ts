// What kind of idea something is (decision 58), so a place's ideas read as
// "where to eat", "what to see", "how to get around". "other" is what every
// idea from before kinds existed became.
export const IDEA_KINDS = ["see", "eat", "do", "transport", "other"] as const;

export type IdeaKind = (typeof IDEA_KINDS)[number];

/** A stored or snapshotted kind; anything unknown or missing reads as "other". */
export function ideaKind(value: unknown): IdeaKind {
  return typeof value === "string" && (IDEA_KINDS as readonly string[]).includes(value) ? (value as IdeaKind) : "other";
}
