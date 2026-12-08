import { lazy, Suspense, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "react-router";
import { AI_SETTINGS_PATH, settingsFrom } from "@/lib/settings-nav";
import { Dialog as DialogPrimitive } from "radix-ui";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { LoadState } from "@/components/LoadState";
import { useStore } from "@/lib/stores/store";
import { useMediaQuery, WIDE_QUERY } from "@/lib/use-media";
import { chatSession } from "./chat-session";
import { assistantStatusQuery } from "./queries";
import { useVisualViewport, isTouchFirst } from "./use-viewport";

// The thread (and the Markdown renderer with it) loads with the first open,
// not with the app.
const ChatThread = lazy(() => import("./ChatThread").then((m) => ({ default: m.ChatThread })));

/**
 * The assistant's chat over the trip: a full-height page on a phone, a
 * panel over the page on the right from `sm` up, and from `lg` up a panel
 * docked beside the page. A Radix dialog: over the page it keeps focus
 * inside while open; docked it does not, so the page next to it stays
 * usable. Escape closes it and focus goes back to the header button. Closing it keeps the conversation (it lives in the trip's
 * ChatSession), and a run goes on while it is closed.
 */
export function AssistantPanel({
  tripId,
  open,
  onOpenChange,
}: {
  tripId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const content = useRef<HTMLDivElement>(null);
  const location = useLocation();
  const viewport = useVisualViewport(open);
  const status = useQuery(assistantStatusQuery);
  const session = chatSession(tripId);
  const hasThread = useStore(session, (s) => s.items.length > 0 || s.running);
  const available = status.data?.available === true;
  // From lg up the panel sits beside the page (which makes room, TripShell)
  // instead of over it, so the itinerary stays in view and in reach while
  // talking about it: not modal, and a click on the page does not close it.
  const docked = useMediaQuery(WIDE_QUERY);

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange} modal={!docked}>
      <DialogPrimitive.Portal>
        {docked ? null : (
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/30 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0 max-sm:hidden" />
        )}
        <DialogPrimitive.Content
          ref={content}
          aria-describedby={undefined}
          // The visible viewport, so the on-screen keyboard never covers the input.
          style={viewport ? { height: viewport.height, top: viewport.top } : undefined}
          className={cn(
            "fixed inset-x-0 top-0 flex h-dvh flex-col bg-background outline-none duration-200 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0 max-sm:data-[state=open]:slide-in-from-bottom-4 sm:left-auto sm:w-[28rem] sm:border-l sm:data-[state=open]:slide-in-from-right-8",
            // Docked: under dialogs and menus the page opens (z-50), with the width the page leaves for it.
            docked ? "z-40 lg:w-[26rem]" : "z-50 sm:shadow-xl",
          )}
          onInteractOutside={(e) => {
            if (docked) e.preventDefault();
          }}
          onEscapeKeyDown={(e) => {
            // Docked, Escape on the page belongs to the page; it closes the panel only from inside it.
            if (docked && !content.current?.contains(document.activeElement)) e.preventDefault();
          }}
          onOpenAutoFocus={(e) => {
            // On a phone, focusing the message box would raise the keyboard
            // over the starting actions; the panel itself takes focus instead.
            if (isTouchFirst() || !available) {
              e.preventDefault();
              content.current?.focus();
            }
          }}
        >
          <header className="flex shrink-0 items-center gap-1 border-b px-2 pt-[env(safe-area-inset-top)]">
            <div className="flex h-14 w-full items-center gap-1">
              <DialogPrimitive.Title className="min-w-0 flex-1 truncate pl-3 font-display text-xl font-normal">
                Assistant
              </DialogPrimitive.Title>
              {available ? (
                // Hidden rather than removed while there is nothing to clear,
                // so the close button never slides under a finger.
                <Button
                  variant="ghost"
                  className={cn("px-3 text-muted-foreground", !hasThread && "invisible")}
                  aria-hidden={!hasThread}
                  tabIndex={hasThread ? undefined : -1}
                  onClick={() => {
                    session.newConversation();
                    content.current?.focus();
                  }}
                >
                  New conversation
                </Button>
              ) : null}
              <DialogPrimitive.Close asChild>
                <Button variant="ghost" size="icon" aria-label="Close the assistant" className="text-muted-foreground">
                  <X className="size-5" />
                </Button>
              </DialogPrimitive.Close>
            </div>
          </header>

          {available && status.data ? (
            <Suspense fallback={<p className="flex-1 px-5 py-10 text-muted-foreground">Loading…</p>}>
              <ChatThread session={session} flows={status.data.flows} />
            </Suspense>
          ) : (
            <div className="flex-1 overflow-y-auto px-5">
              {status.data ? (
                // Shown, not hidden: the brief and compare pages mention the
                // assistant, so whoever opens it learns why it is missing.
                <p className="py-10 text-muted-foreground">
                  The assistant is not set up on this server (an AI provider is needed); everything else works without it.{" "}
                  <Link
                    to={AI_SETTINGS_PATH}
                    state={settingsFrom(location)}
                    className="inline-flex min-h-11 items-center text-foreground underline decoration-border underline-offset-4 hover:decoration-foreground"
                    onClick={() => onOpenChange(false)}
                  >
                    Set it up in Settings → AI
                  </Link>
                </p>
              ) : (
                <LoadState query={status} what="the assistant" />
              )}
            </div>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
