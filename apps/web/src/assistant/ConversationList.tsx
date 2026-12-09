import { useId } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ConversationView } from "@/lib/api";
import { momentText } from "@/lib/format";
import { cn } from "@/lib/utils";
import { groupConversations, subjectLabel, type NewSubject } from "./conversations";

/**
 * The trip's conversations, as a view inside the assistant's panel (on a
 * phone and beside the page alike): starting a new one at the top, then
 * those about the page on screen under "About Bath", then the others,
 * newest first. Each row: the title, what it is about, who started it and
 * when it was last used, or "answering…" while it is busy. No counts.
 */
export function ConversationList({
  conversations,
  loading,
  failed,
  currentId,
  subject,
  removed,
  running,
  onSelect,
  onNew,
}: {
  conversations: ConversationView[] | undefined;
  loading: boolean;
  failed: boolean;
  currentId: string | null;
  /** What the page on screen is about, if anything. */
  subject: NewSubject | null;
  /** The open conversation was just deleted: one sentence at the top. */
  removed: { title: string; by: string | null } | null;
  /** An answer is coming in the open conversation: switching waits for it. */
  running: boolean;
  onSelect: (conversation: ConversationView) => void;
  onNew: (subject: NewSubject | null) => void;
}) {
  const id = useId();
  const groups = groupConversations(conversations ?? [], subject, subject?.name ?? null);
  const aboutLabel = subject ? (subject.type === "itinerary" ? "about this itinerary" : `about ${subject.name}`) : null;

  return (
    <div className="flex flex-col gap-5 px-3 py-4">
      {removed ? (
        <p role="status" className="px-2 text-sm text-muted-foreground">
          {removed.by ? `${removed.by} deleted` : "Deleted"} {removed.title ? `“${removed.title}”` : "the conversation"}. It is gone for
          everyone on the trip; the changes it made stay.
        </p>
      ) : null}

      <div className="flex flex-col items-start">
        <Button variant="ghost" className="px-2 text-tint" disabled={running} onClick={() => onNew(null)}>
          <Plus /> New conversation
        </Button>
        {subject ? (
          <Button variant="ghost" className="max-w-full px-2 text-tint" disabled={running} onClick={() => onNew(subject)}>
            <Plus /> <span className="truncate">New conversation {aboutLabel}</span>
          </Button>
        ) : null}
        {running ? <p className="px-2 text-sm text-muted-foreground">You can switch once the answer is finished.</p> : null}
      </div>

      {groups.length === 0 ? (
        <p className="px-2 text-muted-foreground">
          {loading ? "Loading…" : failed ? "The conversations could not be loaded. Try again in a moment." : "No conversations yet."}
        </p>
      ) : (
        groups.map((group, g) => {
          const headingId = `${id}-${g}`;
          return (
            <section key={group.heading ?? "all"} aria-labelledby={group.heading ? headingId : undefined} aria-label={group.heading ? undefined : "Conversations"}>
              {group.heading ? (
                <h3 id={headingId} className="px-2 pb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                  {group.heading}
                </h3>
              ) : null}
              <ul className="flex flex-col">
                {group.conversations.map((c) => (
                  <li key={c.id}>
                    <Row conversation={c} current={c.id === currentId} showSubject={!group.heading?.startsWith("About ")} disabled={running && c.id !== currentId} onSelect={onSelect} />
                  </li>
                ))}
              </ul>
            </section>
          );
        })
      )}
    </div>
  );
}

function Row({
  conversation: c,
  current,
  showSubject,
  disabled,
  onSelect,
}: {
  conversation: ConversationView;
  current: boolean;
  showSubject: boolean;
  disabled: boolean;
  onSelect: (conversation: ConversationView) => void;
}) {
  const about = showSubject ? subjectLabel(c.subject) : null;
  const when = c.busy ? "answering…" : momentText(c.lastMessageAt);
  return (
    <button
      type="button"
      disabled={disabled}
      aria-current={current ? "true" : undefined}
      onClick={() => onSelect(c)}
      className={cn(
        "flex min-h-14 w-full flex-col justify-center gap-0.5 rounded-lg px-2 py-2 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
        current && "bg-secondary",
      )}
    >
      <span className="w-full truncate font-medium">{c.title}</span>
      <span className="w-full truncate text-sm text-muted-foreground">
        {about ? <span className="text-foreground/80">{about} · </span> : null}
        by {c.createdBy.label} · {when}
      </span>
    </button>
  );
}
