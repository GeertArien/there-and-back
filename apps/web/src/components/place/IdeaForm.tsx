import { useId, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { IdeaKind } from "@there-and-back/core";
import { errorMessage } from "@/lib/api";
import { IDEA_KIND_LABELS, IDEA_KIND_ORDER, kindOf } from "@/lib/ideas";
import { fieldError } from "@/lib/places";
import type { IdeaInput, IdeaPatch } from "@/lib/stop-types";
import type { PlaceDetail } from "@/lib/types";

type Idea = PlaceDetail["ideas"][number];

export interface IdeaFormValues {
  title: string;
  note: string;
  link: string;
  kind: IdeaKind;
  bookAhead: boolean;
}

export const ideaValues = (idea?: Idea): IdeaFormValues => ({
  title: idea?.title ?? "",
  note: idea?.note ?? "",
  link: idea?.link ?? "",
  kind: idea ? kindOf(idea) : "other",
  bookAhead: idea?.bookAhead ?? false,
});

/** What to send: a new idea in full, or only what changed (an emptied link is removed). */
export function ideaChanges(values: IdeaFormValues, idea?: Idea): IdeaInput | IdeaPatch {
  const title = values.title.trim();
  const note = values.note.trim();
  const link = values.link.trim();
  if (!idea) {
    return {
      title,
      ...(note ? { note } : {}),
      ...(link ? { link } : {}),
      // "other" is the server's default: left out, as the other defaults are.
      ...(values.kind !== "other" ? { kind: values.kind } : {}),
      ...(values.bookAhead ? { bookAhead: true } : {}),
    };
  }
  const patch: IdeaPatch = {};
  if (title !== idea.title) patch.title = title;
  if (note !== idea.note) patch.note = note;
  if (link !== (idea.link ?? "")) patch.link = link || null;
  if (values.kind !== kindOf(idea)) patch.kind = values.kind;
  if (values.bookAhead !== idea.bookAhead) patch.bookAhead = values.bookAhead;
  return patch;
}

/**
 * An idea's title, kind, note, link and "book ahead", to add one or edit one. The
 * title is required; the link must be an http(s) address, and the server's
 * words for a link it refuses are shown under the link.
 */
export function IdeaForm({
  idea,
  pending,
  error,
  onSave,
  onCancel,
}: {
  idea?: Idea;
  pending: boolean;
  error: unknown;
  onSave: (changes: IdeaInput | IdeaPatch) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [values, setValues] = useState(() => ideaValues(idea));
  const [titleMissing, setTitleMissing] = useState(false);
  // The server's error applies to what was sent; editing a field takes its message away.
  const [edited, setEdited] = useState<Set<keyof IdeaFormValues>>(new Set());
  const set = <K extends keyof IdeaFormValues>(key: K, value: IdeaFormValues[K]) => {
    setValues((v) => ({ ...v, [key]: value }));
    setEdited((e) => new Set(e).add(key));
    if (key === "title") setTitleMissing(false);
  };

  const titleError = titleMissing ? "Give the idea a title." : !edited.has("title") ? fieldError(error, "title") : null;
  const linkError = !edited.has("link") ? fieldError(error, "link") : null;
  const otherError = error && !fieldError(error, "title") && !fieldError(error, "link") ? errorMessage(error) : null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!values.title.trim()) return setTitleMissing(true);
    const changes = ideaChanges(values, idea);
    if (Object.keys(changes).length === 0) return onCancel();
    setEdited(new Set());
    onSave(changes);
  };

  return (
    <form
      onSubmit={submit}
      noValidate
      aria-label={idea ? `Edit ${idea.title}` : "New idea"}
      className="flex flex-col gap-4 rounded-lg border bg-card p-4"
    >
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-title`}>Title</Label>
        <Input
          id={`${id}-title`}
          value={values.title}
          onChange={(e) => set("title", e.target.value)}
          placeholder="Roman Baths"
          autoComplete="off"
          autoFocus
          aria-invalid={titleError ? true : undefined}
          aria-describedby={titleError ? `${id}-title-error` : undefined}
        />
        {titleError ? (
          <p id={`${id}-title-error`} className="text-sm text-attention">
            {titleError}
          </p>
        ) : null}
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-kind`}>Kind</Label>
        {/* The device's own picker: five choices, and no room taken while closed. */}
        <select
          id={`${id}-kind`}
          value={values.kind}
          onChange={(e) => set("kind", e.target.value as IdeaKind)}
          className="h-11 w-full rounded-md border border-input bg-card px-3 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {IDEA_KIND_ORDER.map((kind) => (
            <option key={kind} value={kind}>
              {IDEA_KIND_LABELS[kind]}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-note`}>Note</Label>
        <Textarea id={`${id}-note`} value={values.note} onChange={(e) => set("note", e.target.value)} rows={2} className="min-h-16" />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-link`}>Link</Label>
        <Input
          id={`${id}-link`}
          type="url"
          inputMode="url"
          value={values.link}
          onChange={(e) => set("link", e.target.value)}
          placeholder="https://"
          autoComplete="off"
          aria-invalid={linkError ? true : undefined}
          aria-describedby={linkError ? `${id}-link-error` : undefined}
        />
        {linkError ? (
          <p id={`${id}-link-error`} className="text-sm text-attention">
            {linkError}
          </p>
        ) : null}
      </div>
      <label htmlFor={`${id}-book`} className="-my-1 flex min-h-11 items-center gap-3 text-[15px]">
        <input
          id={`${id}-book`}
          type="checkbox"
          checked={values.bookAhead}
          onChange={(e) => set("bookAhead", e.target.checked)}
          className="size-5 accent-[var(--tint)]"
        />
        Book ahead
      </label>
      {otherError ? (
        <p className="text-sm text-attention" role="alert">
          {otherError}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : idea ? "Save" : "Add idea"}
        </Button>
      </div>
    </form>
  );
}
