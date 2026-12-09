import { lazy, Suspense, useEffect, useEffectEvent, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "react-router";
import { AI_SETTINGS_PATH, settingsFrom } from "@/lib/settings-nav";
import { Dialog as DialogPrimitive } from "radix-ui";
import { ChevronLeft, MessagesSquare, MoreHorizontal, Pencil, Shrink, SquarePen, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { PromptDialog } from "@/components/PromptDialog";
import { cn } from "@/lib/utils";
import { LoadState } from "@/components/LoadState";
import { tripQuery } from "@/lib/queries/trips";
import { toast } from "@/lib/stores/toast";
import { useStore } from "@/lib/stores/store";
import { useMediaQuery, WIDE_QUERY } from "@/lib/use-media";
import { chatSession, type ChatSession } from "./chat-session";
import { ConversationList } from "./ConversationList";
import { describePage, placeStarters, subjectLabel, type NewSubject } from "./conversations";
import { assistantPanel } from "./panel-store";
import { assistantStatusQuery, conversationsQuery } from "./queries";
import { contextFromPath } from "./stream";
import { useVisualViewport, isTouchFirst } from "./use-viewport";

// The thread (and the Markdown renderer with it) loads with the first open,
// not with the app.
const ChatThread = lazy(() => import("./ChatThread").then((m) => ({ default: m.ChatThread })));

/**
 * The assistant's chat over the trip: a full-height page on a phone, a
 * panel over the page on the right from `sm` up, and from `lg` up a panel
 * docked beside the page. A Radix dialog: over the page it keeps focus
 * inside while open; docked it does not, so the page next to it stays
 * usable. Escape closes it and focus goes back to the header button.
 * Closing it keeps the conversation (it lives in the trip's ChatSession),
 * and a run goes on while it is closed.
 *
 * Two views in the same frame (decision 59): the open conversation, with
 * its title and what it is about in the header, and the trip's list of
 * conversations, one tap away from the header.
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
  const state = useStore(session);
  const available = status.data?.available === true;
  const trip = useQuery(tripQuery(tripId));
  const conversations = useQuery({ ...conversationsQuery(tripId), enabled: open && available });
  const page = describePage(contextFromPath(location.pathname, tripId), trip.data ?? null);
  // The open conversation was deleted (here or by someone else): the list, with one sentence.
  const view = useStore(assistantPanel, (s) => (state.removed ? "list" : s.view));
  const setView = (next: "thread" | "list") => assistantPanel.setView(next);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // From lg up the panel sits beside the page (which makes room, TripShell)
  // instead of over it, so the itinerary stays in view and in reach while
  // talking about it: not modal, and a click on the page does not close it.
  const docked = useMediaQuery(WIDE_QUERY);

  // Which conversation to show is decided when the panel opens, or when a
  // page asks for one ("Ask the assistant about Bath"), not on every page:
  // moving around with the panel open keeps the conversation.
  const openFor = useEffectEvent((opening: boolean) => {
    const request = assistantPanel.takeAbout();
    if (request) void session.openAbout(request);
    else if (opening) void session.open(page.subject);
  });
  const about = useStore(assistantPanel, (s) => s.about);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (!open) {
      wasOpen.current = false;
      return;
    }
    if (!available) return;
    openFor(!wasOpen.current);
    wasOpen.current = true;
  }, [open, available, about]);

  const listed = conversations.data?.find((c) => c.id === state.conversationId) ?? null;
  const meta = state.conversationId ? (listed ?? (state.meta?.id === state.conversationId ? state.meta : null)) : null;
  const kind = meta?.subject.type ?? state.newSubject?.type ?? "trip";
  const subjectName = meta ? subjectLabel(meta.subject) : (state.newSubject?.name ?? null);
  const title = meta?.title ?? (state.conversationId ? "" : "New conversation");
  const hasThread = state.items.length > 0 || state.running || state.conversationId !== null || state.newSubject !== null;
  const members = trip.data?.members.length ?? 0;

  const showList = () => {
    setView("list");
    void conversations.refetch();
  };
  const startNew = (about: NewSubject | null) => {
    session.newConversation(about);
    setView("thread");
    content.current?.focus();
  };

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
          {/* The dialog's name stays "Assistant"; the header shows the conversation. */}
          <DialogPrimitive.Title className="sr-only">Assistant</DialogPrimitive.Title>
          <header className="flex shrink-0 items-center border-b px-2 pt-[env(safe-area-inset-top)]">
            <div className="flex h-14 w-full items-center gap-0.5">
              {!available ? (
                <p aria-hidden className="min-w-0 flex-1 truncate pl-3 font-display text-xl">
                  Assistant
                </p>
              ) : view === "list" ? (
                <>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Back to the conversation"
                    title="Back to the conversation"
                    className="text-muted-foreground"
                    onClick={() => {
                      session.dismissRemoved();
                      setView("thread");
                    }}
                  >
                    <ChevronLeft className="size-5" />
                  </Button>
                  <h2 className="min-w-0 flex-1 truncate pl-1 font-display text-xl font-normal">Conversations</h2>
                </>
              ) : (
                <>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Conversations"
                    title="All conversations"
                    className="text-muted-foreground"
                    onClick={showList}
                  >
                    <MessagesSquare className="size-5" />
                  </Button>
                  <div className="flex min-w-0 flex-1 flex-col pl-1 leading-tight">
                    <h2 className="truncate font-display text-lg font-normal">{title || " "}</h2>
                    {subjectName ? <p className="truncate text-xs text-muted-foreground">About {subjectName}</p> : null}
                  </div>
                  {/* Hidden rather than removed while there is nothing to clear, so the buttons never slide under a finger. */}
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="New conversation"
                    title="New conversation"
                    className={cn("text-muted-foreground", !hasThread && "invisible")}
                    aria-hidden={!hasThread}
                    tabIndex={hasThread ? undefined : -1}
                    disabled={state.running}
                    onClick={() => startNew(null)}
                  >
                    <SquarePen className="size-5" />
                  </Button>
                  <ConversationMenu
                    session={session}
                    hidden={!state.conversationId}
                    canCompact={status.data?.compaction !== false && state.items.length > 0}
                    onRename={() => setRenaming(true)}
                    onDelete={() => setDeleting(true)}
                  />
                </>
              )}
              <DialogPrimitive.Close asChild>
                <Button variant="ghost" size="icon" aria-label="Close the assistant" title="Close" className="text-muted-foreground">
                  <X className="size-5" />
                </Button>
              </DialogPrimitive.Close>
            </div>
          </header>

          {available && status.data ? (
            view === "list" ? (
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                <ConversationList
                  conversations={conversations.data}
                  loading={conversations.isPending}
                  failed={conversations.isError}
                  currentId={state.conversationId}
                  subject={page.subject}
                  removed={state.removed}
                  running={state.running}
                  onSelect={(c) => {
                    void session.select(c);
                    setView("thread");
                  }}
                  onNew={startNew}
                />
              </div>
            ) : (
              <Suspense fallback={<p className="flex-1 px-5 py-10 text-muted-foreground">Loading…</p>}>
                <ChatThread
                  session={session}
                  // The flows plan the whole trip; a place has its own three questions.
                  flows={kind === "trip" ? status.data.flows : []}
                  starters={kind === "place" && subjectName ? placeStarters(meta?.subject.name ?? subjectName) : []}
                  showAuthors={members > 1}
                  pageLine={page.line}
                  placeholder={kind !== "trip" && subjectName ? `Ask about ${meta?.subject.name ?? subjectName}…` : "Ask about this trip…"}
                />
              </Suspense>
            )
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

          <PromptDialog
            open={renaming}
            onOpenChange={setRenaming}
            title="Rename this conversation"
            description="The new name is shown to everyone on the trip."
            label="Name"
            initial={title}
            submitLabel="Rename"
            onSubmit={(value) => {
              const name = value.trim();
              if (!name || name === title) return;
              void session.rename(name).then((problem) => problem && toast.error(problem));
            }}
          />
          <ConfirmDialog
            open={deleting}
            onOpenChange={setDeleting}
            title="Delete this conversation?"
            description={`“${title}” is removed for everyone on the trip, and this cannot be undone. The changes the assistant made stay.`}
            confirmLabel="Delete"
            destructive
            onConfirm={() => void session.remove().then((problem) => problem && toast.error(problem))}
          />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** Rename, Summarise older messages and Delete, for the open conversation, in one quiet menu. */
function ConversationMenu({
  session,
  hidden,
  canCompact,
  onRename,
  onDelete,
}: {
  session: ChatSession;
  hidden: boolean;
  canCompact: boolean;
  onRename: () => void;
  onDelete: () => void;
}) {
  const running = useStore(session, (s) => s.running || s.busyBy !== null || s.compacting);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Conversation actions"
          title="Rename, summarise or delete"
          // Hidden rather than removed (a new conversation has nothing to change yet), so the buttons stay put.
          className={cn("text-muted-foreground", hidden && "invisible")}
          aria-hidden={hidden}
          tabIndex={hidden ? -1 : undefined}
        >
          <MoreHorizontal className="size-5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-w-72">
        <DropdownMenuItem onSelect={onRename}>
          <Pencil /> Rename…
        </DropdownMenuItem>
        {canCompact ? (
          <DropdownMenuItem disabled={running} onSelect={() => void session.compact()} className="items-start">
            <Shrink className="mt-0.5" />
            <span className="flex flex-col gap-0.5">
              <span>Summarise older messages</span>
              <span className="text-xs text-muted-foreground">The assistant keeps a summary and reads less; you still see everything.</span>
            </span>
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" disabled={running} onSelect={onDelete}>
          <Trash2 className="text-destructive" /> Delete…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
