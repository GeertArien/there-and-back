import { useEffect, useId } from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useStore } from "@/lib/stores/store";
import { toast } from "@/lib/stores/toast";

/** Space between the toasts and whatever they keep clear of. */
const GAP_PX = 8;

/**
 * Quiet one-line notices, bottom-centre, above the phone's home indicator,
 * at most three. While the assistant's message box or a bottom sheet is
 * open, they sit just above it instead of over it (useKeepClearOfToasts).
 */
export function Toaster() {
  const { items, clearance } = useStore(toast);
  return (
    <div
      className={cn(
        "pointer-events-none fixed inset-x-0 bottom-0 z-[60] flex flex-col items-center gap-2 px-4",
        clearance === 0 && "pb-[max(1rem,env(safe-area-inset-bottom))]",
      )}
      style={clearance > 0 ? { paddingBottom: clearance + GAP_PX } : undefined}
      aria-live="polite"
      aria-atomic="false"
    >
      {items.map((t) => (
        <div
          key={t.id}
          role={t.kind === "error" ? "alert" : "status"}
          className={cn(
            "pointer-events-auto flex w-full max-w-md animate-in items-center gap-1 rounded-lg border bg-popover py-1 pr-1 pl-4 text-sm text-popover-foreground shadow-md duration-200 fade-in-0 slide-in-from-bottom-2",
            t.kind === "error" && "border-attention/50",
          )}
        >
          <span className={cn("min-w-0 flex-1 py-2 leading-snug", t.kind === "error" && "text-attention")}>
            {t.message}
          </span>
          {t.action ? (
            <button
              type="button"
              onClick={() => {
                t.action?.run();
                toast.dismiss(t.id);
              }}
              className="h-11 shrink-0 rounded-md px-3 font-medium text-tint hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              {t.action.label}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => toast.dismiss(t.id)}
            aria-label="Dismiss"
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <X className="size-4" />
          </button>
        </div>
      ))}
    </div>
  );
}

/**
 * How much of the bottom of the visible screen `el` covers: from its top
 * edge down, when it reaches the bottom (a sheet, the message box); 0 for
 * anything that does not (a centred dialog).
 */
export function bottomCover(rect: { top: number; bottom: number }, viewportBottom: number): number {
  return rect.bottom >= viewportBottom - 2 ? Math.max(0, viewportBottom - rect.top) : 0;
}

/**
 * Keeps toasts clear of `el` while it is on screen: for things at the
 * bottom of the screen that a toast must not cover, such as the assistant's
 * message box or a sheet's action. Follows its size, the on-screen
 * keyboard, and the end of its opening animation. Takes the element itself
 * (from a callback ref), since dialogs mount their content only when open.
 */
export function useKeepClearOfToasts(el: HTMLElement | null): void {
  const key = useId();
  useEffect(() => {
    if (!el) return;
    const viewport = window.visualViewport;
    const measure = () => {
      const bottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
      toast.keepClear(key, bottomCover(el.getBoundingClientRect(), bottom));
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(el);
    el.addEventListener("animationend", measure);
    viewport?.addEventListener("resize", measure);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      el.removeEventListener("animationend", measure);
      viewport?.removeEventListener("resize", measure);
      window.removeEventListener("resize", measure);
      toast.release(key);
    };
  }, [el, key]);
}
