import { useId, useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/api";
import { momentText } from "@/lib/format";
import { addCommentMutation, removeCommentMutation, updateCommentMutation } from "@/lib/queries/places";
import type { CommentView } from "@/lib/types";

/** Who wrote a comment, as people read it. */
export function authorName(author: CommentView["author"]): string {
  if (author.kind === "ai") return "The assistant";
  return author.label.trim() || "Someone";
}

/**
 * The comments on a place, oldest first, each with who wrote it and when
 * ("edited" once it was changed). Anyone can add one (it is written under
 * the name this device sends), and edit or remove any: the two of you plan
 * together. Removing asks nothing first; the notice offers Undo.
 */
export function CommentList({ tripId, place }: { tripId: string; place: { id: string; name: string; comments: CommentView[] } }) {
  const [editing, setEditing] = useState<string | null>(null);
  const update = useMutation({
    ...updateCommentMutation,
    onSuccess: async (...args) => {
      await updateCommentMutation.onSuccess?.(...args);
      setEditing(null);
    },
  });
  const remove = useMutation(removeCommentMutation);

  return (
    <div className="flex flex-col gap-4">
      {place.comments.length > 0 ? (
        <ul aria-label={`Comments on ${place.name}`} className="flex flex-col divide-y divide-border border-y">
          {place.comments.map((comment) => {
            const who = authorName(comment.author);
            return editing === comment.id ? (
              <li key={comment.id} className="py-3">
                <CommentForm
                  label={`Edit the comment by ${who}`}
                  initial={comment.text}
                  submitLabel="Save"
                  pending={update.isPending}
                  error={update.error}
                  onCancel={() => setEditing(null)}
                  onSave={(text) =>
                    text === comment.text ? setEditing(null) : update.mutate({ tripId, commentId: comment.id, text })
                  }
                />
              </li>
            ) : (
              <li key={comment.id} aria-label={`Comment by ${who}`} className="flex items-start gap-2 py-3">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <p className="text-sm text-muted-foreground">
                    <span className="font-medium text-foreground">{who}</span>
                    {" · "}
                    <time dateTime={comment.createdAt}>{momentText(comment.createdAt)}</time>
                    {comment.updatedAt !== comment.createdAt ? " · edited" : ""}
                  </p>
                  <p className="leading-relaxed break-words whitespace-pre-line">{comment.text}</p>
                </div>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon" className="-my-1 -mr-2 text-muted-foreground" aria-label={`Actions for the comment by ${who}`}>
                      <MoreHorizontal className="size-5" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      onSelect={() => {
                        update.reset();
                        setEditing(comment.id);
                      }}
                    >
                      <Pencil /> Edit
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" onSelect={() => remove.mutate({ tripId, commentId: comment.id })}>
                      <Trash2 className="text-destructive" /> Remove
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-muted-foreground">No comments yet. They show in every itinerary that goes here.</p>
      )}
      <NewComment tripId={tripId} place={place} />
    </div>
  );
}

/** The box under the comments; it empties once its comment is saved. */
function NewComment({ tripId, place }: { tripId: string; place: { id: string; name: string } }) {
  // Remounting the form clears it after a save.
  const [round, setRound] = useState(0);
  const add = useMutation({
    ...addCommentMutation,
    onSuccess: async (...args) => {
      await addCommentMutation.onSuccess?.(...args);
      setRound((r) => r + 1);
    },
  });
  return (
    <CommentForm
      key={round}
      label="New comment"
      initial=""
      submitLabel="Add comment"
      pending={add.isPending}
      error={add.error}
      onSave={(text) => add.mutate({ tripId, placeId: place.id, name: place.name, text })}
    />
  );
}

function CommentForm({
  label,
  initial,
  submitLabel,
  pending,
  error,
  onSave,
  onCancel,
}: {
  label: string;
  initial: string;
  submitLabel: string;
  pending: boolean;
  error: unknown;
  onSave: (text: string) => void;
  onCancel?: () => void;
}) {
  const id = useId();
  const [text, setText] = useState(initial);
  const [empty, setEmpty] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return setEmpty(true);
    onSave(text.trim());
  };
  const problem = empty ? "Write something first." : error ? errorMessage(error) : null;
  return (
    <form onSubmit={submit} noValidate aria-label={label} className="flex flex-col gap-2">
      <Label htmlFor={id} className={onCancel ? "sr-only" : undefined}>
        {onCancel ? "Comment" : "Add a comment"}
      </Label>
      <Textarea
        id={id}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setEmpty(false);
        }}
        rows={onCancel ? 3 : 2}
        className="min-h-16"
        autoFocus={Boolean(onCancel)}
        aria-invalid={problem ? true : undefined}
        aria-describedby={problem ? `${id}-error` : undefined}
      />
      {problem ? (
        <p id={`${id}-error`} className="text-sm text-attention" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        {onCancel ? (
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
        <Button type="submit" variant={onCancel ? "default" : "outline"} disabled={pending}>
          {pending ? "Saving…" : submitLabel}
        </Button>
      </div>
    </form>
  );
}
