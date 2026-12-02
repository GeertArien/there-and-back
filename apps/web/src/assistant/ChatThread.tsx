import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useKeepClearOfToasts } from "@/components/ui/toaster";
import type { AssistantFlow } from "@/lib/api";
import { useStore } from "@/lib/stores/store";
import { cn } from "@/lib/utils";
import { activity, type ChatItem } from "./chat-state";
import type { ChatSession } from "./chat-session";
import { ReplyMarkdown } from "./Markdown";
import { isTouchFirst } from "./use-viewport";

/** Within this many pixels of the end counts as "at the bottom". */
const NEAR_BOTTOM_PX = 48;

/**
 * The conversation and the message box. While an answer streams the view
 * follows it, unless the person scrolled up to read: then it stays put
 * until they scroll back down (or send something).
 */
export function ChatThread({ session, flows }: { session: ChatSession; flows: AssistantFlow[] }) {
  const state = useStore(session);
  const now = activity(state);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const toBottom = () => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  };
  // After every change to what is shown.
  useLayoutEffect(toBottom, [state.items, now]);
  // And when the panel itself changes size (the keyboard opens, a rotation).
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(toBottom);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const follow = () => {
    stick.current = true;
  };
  const start = (flow: AssistantFlow) => {
    follow();
    session.startFlow(flow);
  };
  const empty = state.items.length === 0 && !state.running;

  return (
    <>
      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
        }}
      >
        <div className="mx-auto flex w-full max-w-xl flex-col gap-5 px-5 py-6">
          {empty ? (
            <Starters flows={flows} onStart={start} />
          ) : (
            <ol role="log" aria-label="Conversation" aria-busy={state.running} className="flex flex-col gap-5">
              {state.items.map((item) => (
                <li key={item.id} className="flex flex-col">
                  <Item item={item} onUndo={() => void session.undo(item.id)} />
                </li>
              ))}
            </ol>
          )}
          <p aria-live="polite" className={cn("text-sm text-muted-foreground", !now && "sr-only")}>
            {now ? (
              <>
                <span aria-hidden className="mr-2 inline-block size-1.5 animate-pulse rounded-full bg-tint align-middle" />
                {now}
              </>
            ) : null}
          </p>
        </div>
      </div>
      <Composer
        session={session}
        running={state.running}
        draft={state.draft}
        onSend={follow}
        // In a conversation the flows stay one tap away (after the
        // interview, "Generate options" is the natural next step); an
        // empty one has the large starters above instead.
        flows={empty ? [] : flows}
        onStart={start}
      />
    </>
  );
}

/** The flows, for an empty conversation: one calm button each. */
function Starters({ flows, onStart }: { flows: AssistantFlow[]; onStart: (flow: AssistantFlow) => void }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-4">
      <p className="text-muted-foreground">Start with one of these, or ask anything about this trip below.</p>
      <div className="flex flex-col gap-3">
        {flows.map((flow) => (
          <button
            key={flow.name}
            type="button"
            onClick={() => onStart(flow)}
            // Named by the title alone; the description is read as its description.
            aria-label={flow.title}
            aria-describedby={`${id}-${flow.name}`}
            className="flex min-h-11 flex-col gap-1 rounded-xl border bg-card px-4 py-3 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="font-medium">{flow.title}</span>
            <span id={`${id}-${flow.name}`} className="text-sm leading-snug text-muted-foreground">
              {flow.description}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

function Item({ item, onUndo }: { item: ChatItem; onUndo: () => void }) {
  switch (item.kind) {
    case "user":
      return (
        <p className="ml-auto max-w-[85%] rounded-xl bg-secondary px-3.5 py-2 break-words whitespace-pre-wrap">
          {item.flow ? <span className="sr-only">Started: </span> : null}
          {item.text}
        </p>
      );
    case "assistant":
      return (
        <div className="text-[15px] leading-relaxed break-words">
          <ReplyMarkdown text={item.text} />
        </div>
      );
    case "change":
      return <ChangeLine item={item} onUndo={onUndo} />;
    case "notice":
      return (
        <p role={item.tone === "problem" ? "alert" : undefined} className={cn("text-sm", item.tone === "problem" ? "text-attention" : "text-muted-foreground")}>
          {item.text}
        </p>
      );
  }
}

/** A change the assistant made: its summary, and Undo for exactly that change. */
function ChangeLine({ item, onUndo }: { item: Extract<ChatItem, { kind: "change" }>; onUndo: () => void }) {
  const undone = item.undo.status === "undone";
  return (
    <div className="flex flex-col gap-1 border-l-2 border-tint/60 pl-3" aria-label={`Change: ${item.summary}`} role="group">
      <div className="flex items-center gap-2">
        <p className={cn("min-w-0 flex-1 text-sm leading-snug", undone && "text-muted-foreground line-through decoration-muted-foreground/60")}>
          {item.summary}
        </p>
        {undone ? (
          <span className="shrink-0 px-2 text-sm text-muted-foreground">Undone</span>
        ) : (
          <Button
            variant="ghost"
            className="-my-1 shrink-0 px-3 text-tint"
            aria-label={`Undo: ${item.summary}`}
            disabled={item.undo.status === "pending"}
            onClick={onUndo}
          >
            {item.undo.status === "pending" ? "Undoing…" : "Undo"}
          </Button>
        )}
      </div>
      {item.undo.status === "refused" ? <p className="text-sm text-attention" role="alert">{item.undo.message}</p> : null}
    </div>
  );
}

function Composer({
  session,
  running,
  draft,
  onSend,
  flows,
  onStart,
}: {
  session: ChatSession;
  running: boolean;
  draft: string;
  onSend: () => void;
  /** The flows to offer as quiet actions above the box (none for an empty thread). */
  flows: AssistantFlow[];
  onStart: (flow: AssistantFlow) => void;
}) {
  const id = useId();
  // Toasts sit above the message box, never over it.
  const [form, setForm] = useState<HTMLFormElement | null>(null);
  useKeepClearOfToasts(form);
  const send = () => {
    if (session.send(draft)) onSend();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    send();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter sends on a keyboard; Shift+Enter (and Enter on a phone) is a new line.
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || isTouchFirst()) return;
    e.preventDefault();
    send();
  };

  return (
    <form
      ref={setForm}
      onSubmit={submit}
      className={cn(
        "shrink-0 border-t bg-background px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]",
        flows.length > 0 ? "pt-1" : "pt-3",
      )}
    >
      {flows.length > 0 ? (
        // Hidden, not removed, while a run goes (one run at a time), so the
        // message box does not jump when it starts or ends.
        <div
          role="group"
          aria-label="Start a flow"
          aria-hidden={running || undefined}
          // Tight padding and no gap, so three flows fit on one line down to
          // a 360 px phone; the first label lines up with the message box.
          className={cn("mx-auto flex h-11 w-full max-w-xl items-center", running && "invisible")}
        >
          {flows.map((flow) => (
            <Button
              key={flow.name}
              type="button"
              variant="ghost"
              className="h-11 shrink-0 px-2 text-sm font-normal text-muted-foreground first:-ml-0.5"
              title={flow.description}
              onClick={() => onStart(flow)}
            >
              {flow.title}
            </Button>
          ))}
        </div>
      ) : null}
      <div className="mx-auto flex w-full max-w-xl items-end gap-2">
        <label htmlFor={id} className="sr-only">
          Message
        </label>
        <Textarea
          id={id}
          rows={1}
          value={draft}
          onChange={(e) => session.setDraft(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Ask about this trip…"
          enterKeyHint="enter"
          maxLength={8000}
          className="max-h-40 min-h-11 resize-none py-2.5"
        />
        {running ? (
          <Button type="button" variant="outline" onClick={() => session.stop()}>
            Stop
          </Button>
        ) : (
          <Button type="submit" disabled={!draft.trim()}>
            Send
          </Button>
        )}
      </div>
    </form>
  );
}
