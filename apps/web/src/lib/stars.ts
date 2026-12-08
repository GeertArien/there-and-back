// A place's stars (decision 56): how much the two of you want to go there.
// The words live here so the control, the quiet marks and the notices say
// the same thing.

export const MAX_STARS = 3;

/** What each number of stars means; 0 is no stars at all. */
const MEANING: Record<number, string> = { 1: "maybe", 2: "want to", 3: "must see" };

/** "must see", "want to", "maybe"; "" for none. */
export function starsMeaning(stars: number): string {
  return MEANING[stars] ?? "";
}

/** The name a star of the control carries: "1 star: maybe", "2 stars: want to". */
export function starLabel(n: number): string {
  return `${n} ${n === 1 ? "star" : "stars"}: ${starsMeaning(n)}`;
}

/** The notice after a change, in the change log's words: "Gave Bath 2 stars." or "Removed Bath's stars." */
export function starsNotice(name: string, stars: number): string {
  return stars === 0 ? `Removed ${name}'s stars.` : `Gave ${name} ${stars} ${stars === 1 ? "star" : "stars"}.`;
}

/** A number from the server or a test, kept within 0 to 3. */
export function clampStars(stars: number | undefined): number {
  return Math.max(0, Math.min(MAX_STARS, Math.round(stars ?? 0)));
}
