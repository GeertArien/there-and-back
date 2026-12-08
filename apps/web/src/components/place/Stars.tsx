import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Star } from "lucide-react";
import { MAX_STARS, clampStars, starLabel, starsMeaning } from "@/lib/stars";
import { cn } from "@/lib/utils";

const NUMBERS = Array.from({ length: MAX_STARS }, (_, i) => i + 1);

const capitalised = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Quiet stars after a place's name where they cannot be changed (an
 * itinerary's stops, a stop's page): as many small stars as the place has,
 * nothing when it has none. A screen reader hears "(2 stars: want to)".
 */
export function StarMark({ stars, className }: { stars: number; className?: string }) {
  const n = clampStars(stars);
  if (n === 0) return null;
  return (
    <span className={cn("inline-flex shrink-0 gap-px text-tint", className)}>
      {NUMBERS.slice(0, n).map((i) => (
        <Star key={i} className="size-3 fill-current" aria-hidden />
      ))}
      <span className="sr-only">({starLabel(n)})</span>
    </span>
  );
}

/** How long arrow keys wait before the stars they picked are saved, so 0 → 3 is one change, not three. */
export const KEYBOARD_PAUSE_MS = 700;

/**
 * The stars as a control, where they can be changed (the Places list, a
 * place's page). Tap the n-th star for n stars; tap the current number again
 * to clear them. It is a radio group to assistive technology: Tab reaches
 * it once, the arrow keys (and 0 to 3) pick a number, which is saved once
 * the keys pause or focus leaves; Enter or Space saves at once. `hint`
 * shows what the current number means next to the stars.
 */
export function StarPicker({
  name,
  stars,
  onChange,
  disabled,
  hint = false,
  className,
}: {
  name: string;
  stars: number;
  onChange: (stars: number) => void;
  disabled?: boolean;
  hint?: boolean;
  className?: string;
}) {
  const value = clampStars(stars);
  // Picked with the keyboard and not saved yet.
  const [draft, setDraft] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const shown = draft ?? value;

  const stopTimer = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => stopTimer, []);

  const commit = (next: number) => {
    stopTimer();
    setDraft(null);
    if (next !== value) onChange(next);
  };

  const pick = (n: number) => {
    // After the arrow keys, Enter or Space keeps what is picked; otherwise a tap on the current number clears it.
    if (draft !== null) return commit(n);
    commit(n === value ? 0 : n);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    let next: number | null = null;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") next = Math.min(MAX_STARS, shown + 1);
    else if (e.key === "ArrowLeft" || e.key === "ArrowDown") next = Math.max(0, shown - 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = MAX_STARS;
    else if (/^[0-3]$/.test(e.key)) next = Number(e.key);
    if (next === null) return;
    e.preventDefault();
    setDraft(next);
    buttons.current[Math.max(next, 1) - 1]?.focus();
    stopTimer();
    timer.current = setTimeout(() => commit(next), KEYBOARD_PAUSE_MS);
  };

  return (
    <div className={cn("flex items-center gap-2", className)}>
      {hint ? (
        // The radios already say it to a screen reader.
        <span className="text-sm text-muted-foreground" aria-hidden>
          {shown ? capitalised(starsMeaning(shown)) : "No stars"}
        </span>
      ) : null}
      <div
        role="radiogroup"
        aria-label={`Stars for ${name}`}
        aria-disabled={disabled || undefined}
        className="flex"
        onKeyDown={disabled ? undefined : onKeyDown}
        onBlur={(e) => {
          if (draft !== null && !(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) commit(draft);
        }}
      >
        {NUMBERS.map((n) => {
          const on = n <= shown;
          return (
            <button
              key={n}
              ref={(el) => {
                buttons.current[n - 1] = el;
              }}
              type="button"
              role="radio"
              aria-checked={shown === n}
              aria-label={starLabel(n)}
              title={starLabel(n)}
              // One tab stop: the checked star, or the first while there are none.
              tabIndex={n === Math.max(shown, 1) ? 0 : -1}
              disabled={disabled}
              onClick={() => pick(n)}
              className={cn(
                "flex h-11 w-9 items-center justify-center rounded-md outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
                on ? "text-tint" : "text-muted-foreground/70 hover:text-foreground",
              )}
            >
              <Star className={cn("size-[18px]", on && "fill-current")} aria-hidden />
            </button>
          );
        })}
      </div>
    </div>
  );
}
