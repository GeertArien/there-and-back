import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useStore } from "@/lib/stores/store";
import { toast } from "@/lib/stores/toast";

/** Quiet one-line notices, bottom-centre, above the phone's home indicator. */
export function Toaster() {
  const { items } = useStore(toast);
  return (
    <div
      className="pointer-events-none fixed inset-x-0 bottom-0 z-[60] flex flex-col items-center gap-2 px-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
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
