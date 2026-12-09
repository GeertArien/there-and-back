import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useKeepClearOfToasts } from "@/components/ui/toaster";
import type { AssistantFlow } from "@/lib/api";
import { momentText } from "@/lib/format";
import { useStore } from "@/lib/stores/store";
import { cn } from "@/lib/utils";
import { activity, type ChatItem } from "./chat-state";
import type { ChatSession } from "./chat-session";
import { ReplyMarkdown } from "./Markdown";
import { isTouchFirst } from "./use-viewport";

/** Within this many pixels of the end counts as "at the bottom". */
const NEAR_BOTTOM_PX = 48;

/** A prepared first message: a short label for the button, the full sentence that is sent. */
export interface Starter {
  label: string;
  message: string;
  /** The new conversation's name. */
  title: string;
}

/**
 * The conversation and the message box. While an answer streams the view
 * follows it, unless the person scrolled up to read: then it stays put
 * until they scroll back down (or send something).
 *
 * `flows` are offered in a conversation about the whole trip; `starters`
 * (prepared messages) in one about a place. `showAuthors`: the trip has
 * more than one member, so every message says who wrote it; otherwise only
 * someone else's do. `pageLine` says what the assistant is told about the
 * page ("Looking at: Bath").
 */
export function ChatThread({
  session,
  flows,
  starters = [],
  showAuthors = false,
  pageLine = null,
  placeholder = "Ask about this trip…",
}: {
  session: ChatSession;
  flows: AssistantFlow[];
  starters?: Starter[];
  showAuthors?: boolean;
  pageLine?: string | null;
  placeholder?: string;
}) {
  const state = useStore(session);
  const now = activity(state) ?? (state.compacting ? "Summarising older messages…" : state.busyBy !== null ? asking(state.busyBy) : null);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  // The first item and the height last time, to keep the view where it was when older messages arrive above.
  const lastFirst = useRef<number | undefined>(undefined);
  const lastHeight = useRef(0);

  const toBottom = () => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  };
  // After every change to what is shown.
  useLayoutEffect(() => {
    const el = scroller.current;
    const first = state.items[0]?.id;
    const prepended = lastFirst.current !== undefined && first !== lastFirst.current && state.items.some((i) => i.id === lastFirst.current);
    if (el && prepended) el.scrollTop += el.scrollHeight - lastHeight.current;
    else toBottom();
    lastFirst.current = first;
    lastHeight.current = el?.scrollHeight ?? 0;
  }, [state.items, now]);
  // And when the panel itself changes size (the keyboard opens, a rotation).
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(toBottom);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // Another conversation opened: start at its end.
  useLayoutEffect(() => {
    stick.current = true;
    toBottom();
  }, [state.conversationId]);

  const follow = () => {
    stick.current = true;
  };
  const start = (flow: AssistantFlow) => {
    follow();
    session.startFlow(flow);
  };
  const say = (text: string, title?: string) => {
    follow();
    session.send(text, title ? { title } : {});
  };
  const empty = state.items.length === 0 && !state.running;
  const blocked = state.busyBy !== null;
  const lastId = state.items.at(-1)?.id;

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
          {state.hasMore ? (
            <Button variant="ghost" className="self-center text-muted-foreground" disabled={state.loadingOlder} onClick={() => void session.loadOlder()}>
              {state.loadingOlder ? "Loading…" : "Show earlier messages"}
            </Button>
          ) : null}
          {empty ? (
            starters.length > 0 ? (
              <PlaceStarters starters={starters} disabled={blocked} onStart={(s) => say(s.message, s.title)} />
            ) : flows.length > 0 ? (
              <Starters flows={flows} onStart={start} />
            ) : (
              <p className="text-muted-foreground">Ask anything about it below.</p>
            )
          ) : (
            <ol role="log" aria-label="Conversation" aria-busy={state.running || blocked} className="flex flex-col gap-5">
              {state.items.map((item) => (
                <li key={item.id} className="flex flex-col">
                  <Item
                    item={item}
                    showAuthor={item.kind === "user" && !!item.author && (showAuthors || !item.mine)}
                    // "Ask again" only at the end of the thread, when nothing runs.
                    onRetry={item.kind === "notice" && item.retry && item.id === lastId && !state.running && !blocked ? () => say(item.retry!) : null}
                    onUndo={() => void session.undo(item.id)}
                  />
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
        busyBy={state.busyBy}
        draft={state.draft}
        onSend={follow}
        // In a conversation the flows stay one tap away (after the
        // interview, "Generate options" is the natural next step); an
        // empty one has the large starters above instead.
        flows={empty ? [] : flows}
        onStart={start}
        pageLine={pageLine}
        placeholder={placeholder}
      />
    </>
  );
}

/** "Ann is asking…", or without a name (this person elsewhere, or not known) the plain state. */
function asking(name: string): string {
  return name ? `${name} is asking…` : "The assistant is answering…";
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

/** A new conversation about a place: three prepared questions, sent as ordinary messages. */
function PlaceStarters({ starters, disabled, onStart }: { starters: Starter[]; disabled: boolean; onStart: (starter: Starter) => void }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-4">
      <p className="text-muted-foreground">Start with one of these, or ask anything below.</p>
      <div className="flex flex-col gap-3">
        {starters.map((starter, i) => (
          <button
            key={starter.label}
            type="button"
            disabled={disabled}
            onClick={() => onStart(starter)}
            aria-label={starter.label}
            aria-describedby={`${id}-${i}`}
            className="flex min-h-11 flex-col gap-1 rounded-xl border bg-card px-4 py-3 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          >
            <span className="font-medium">{starter.label}</span>
            <span id={`${id}-${i}`} className="text-sm leading-snug text-muted-foreground">
              {starter.message}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

function Item({
  item,
  showAuthor,
  onRetry,
  onUndo,
}: {
  item: ChatItem;
  showAuthor: boolean;
  onRetry: (() => void) | null;
  onUndo: () => void;
}) {
  switch (item.kind) {
    case "user":
      return <Said item={item} showAuthor={showAuthor} />;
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
        <div className="flex flex-wrap items-center gap-x-2">
          <p role={item.tone === "problem" ? "alert" : undefined} className={cn("text-sm", item.tone === "problem" ? "text-attention" : "text-muted-foreground")}>
            {item.text}
          </p>
          {onRetry ? (
            <Button variant="ghost" className="-my-1 -ml-3 px-3 text-sm text-tint" onClick={onRetry}>
              Ask again
            </Button>
          ) : null}
        </div>
      );
    case "summary":
      // A quiet rule across the thread: above it, the assistant reads the summary.
      return (
        <p role="separator" aria-label={item.text} className="flex items-center gap-3 text-xs text-muted-foreground">
          <span aria-hidden className="h-px min-w-6 flex-1 bg-border" />
          <span aria-hidden className="text-center text-balance">
            {item.text}
          </span>
          <span aria-hidden className="h-px min-w-6 flex-1 bg-border" />
        </p>
      );
  }
}

/**
 * What someone wrote, on the right. The time shows on request (a tap or a
 * click on the message), so the thread stays quiet; screen readers always
 * hear it.
 */
function Said({ item, showAuthor }: { item: Extract<ChatItem, { kind: "user" }>; showAuthor: boolean }) {
  const [timeShown, setTimeShown] = useState(false);
  const time = item.at ? momentText(item.at) : "";
  return (
    <div className="ml-auto flex max-w-[85%] flex-col items-end gap-1">
      {showAuthor || (time && timeShown) ? (
        <p className="px-1 text-xs text-muted-foreground">
          {showAuthor ? item.author : null}
          {showAuthor && time && timeShown ? " · " : null}
          {time && timeShown ? <time dateTime={item.at}>{time}</time> : null}
        </p>
      ) : null}
      <p
        className={cn("rounded-xl bg-secondary px-3.5 py-2 break-words whitespace-pre-wrap", time && "cursor-default")}
        title={time || undefined}
        onClick={time ? () => setTimeShown((v) => !v) : undefined}
      >
        {item.flow ? <span className="sr-only">Started: </span> : null}
        {item.text}
        {time && !timeShown ? <span className="sr-only"> ({time})</span> : null}
      </p>
    </div>
  );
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
  busyBy,
  draft,
  onSend,
  flows,
  onStart,
  pageLine,
  placeholder,
}: {
  session: ChatSession;
  running: boolean;
  /** Someone else's question is being answered: sending waits (see ChatSessionState). */
  busyBy: string | null;
  draft: string;
  onSend: () => void;
  /** The flows to offer as quiet actions above the box (none for an empty thread). */
  flows: AssistantFlow[];
  onStart: (flow: AssistantFlow) => void;
  pageLine: string | null;
  placeholder: string;
}) {
  const id = useId();
  // Toasts sit above the message box, never over it.
  const [form, setForm] = useState<HTMLFormElement | null>(null);
  useKeepClearOfToasts(form);
  const blocked = busyBy !== null;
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
  // While someone else waits for an answer the reason replaces the page's line, in the same place.
  const line = blocked
    ? `${busyBy ? `${busyBy} is asking the assistant` : "The assistant is answering"}; you can send once it has finished.`
    : pageLine;

  return (
    <form
      ref={setForm}
      onSubmit={submit}
      className={cn(
        "shrink-0 border-t bg-background px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]",
        flows.length > 0 || line ? "pt-1" : "pt-3",
      )}
    >
      {flows.length > 0 ? (
        // Hidden, not removed, while a run goes (one run at a time), so the
        // message box does not jump when it starts or ends.
        <div
          role="group"
          aria-label="Start a flow"
          aria-hidden={running || blocked || undefined}
          // Tight padding and no gap, so three flows fit on one line down to
          // a 360 px phone; the first label lines up with the message box.
          className={cn("mx-auto flex h-11 w-full max-w-xl items-center", (running || blocked) && "invisible")}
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
      {line ? (
        <p id={`${id}-line`} className={cn("mx-auto w-full max-w-xl px-0.5 pb-1.5 text-xs", blocked ? "text-foreground" : "truncate text-muted-foreground")}>
          {line}
        </p>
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
          placeholder={placeholder}
          aria-describedby={line ? `${id}-line` : undefined}
          enterKeyHint="enter"
          maxLength={8000}
          className="max-h-40 min-h-11 resize-none py-2.5"
        />
        {running ? (
          <Button type="button" variant="outline" onClick={() => session.stop()}>
            Stop
          </Button>
        ) : (
          <Button type="submit" disabled={!draft.trim() || blocked}>
            Send
          </Button>
        )}
      </div>
    </form>
  );
}
