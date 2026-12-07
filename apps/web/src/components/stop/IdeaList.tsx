import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Bookmark, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { addIdeaMutation, bookAheadMutation, removeIdeaMutation, updateIdeaMutation } from "@/lib/queries/stops";
import type { IdeaInput, IdeaPatch } from "@/lib/stop-types";
import type { StopView } from "@/lib/types";
import { IdeaForm } from "./IdeaForm";
import { IdeaLink } from "./IdeaLink";

/**
 * The ideas of a stop's place: what to do or see, with a note, a link and whether it must
 * be booked ahead. Added, edited and removed in place; each change's notice
 * offers Undo, so removing asks nothing first.
 */
export function IdeaList({ tripId, stop }: { tripId: string; stop: StopView }) {
  // "new", an idea's id, or nothing being edited.
  const [editing, setEditing] = useState<string | null>(null);
  const close = () => setEditing(null);
  const after = <A extends unknown[]>(fn: ((...args: A) => unknown) | undefined) => async (...args: A) => {
    await fn?.(...args);
    close();
  };
  const add = useMutation({ ...addIdeaMutation, onSuccess: after(addIdeaMutation.onSuccess) });
  const update = useMutation({ ...updateIdeaMutation, onSuccess: after(updateIdeaMutation.onSuccess) });
  const toggle = useMutation(bookAheadMutation);
  const remove = useMutation(removeIdeaMutation);

  const open = (key: string) => {
    add.reset();
    update.reset();
    setEditing(key);
  };

  return (
    <div className="flex flex-col gap-3">
      {stop.ideas.length > 0 ? (
        <ul aria-label={`Ideas for ${stop.placeName}`} className="flex flex-col divide-y divide-border border-y">
          {stop.ideas.map((idea) =>
            editing === idea.id ? (
              <li key={idea.id} className="py-3">
                <IdeaForm
                  idea={idea}
                  pending={update.isPending}
                  error={update.error}
                  onCancel={close}
                  onSave={(patch) => update.mutate({ tripId, ideaId: idea.id, title: idea.title, patch: patch as IdeaPatch })}
                />
              </li>
            ) : (
              <li key={idea.id} aria-label={idea.title} className="flex items-start gap-2 py-3">
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <p className="font-medium break-words">{idea.title}</p>
                  {idea.note ? <p className="text-[15px] leading-relaxed whitespace-pre-line text-muted-foreground">{idea.note}</p> : null}
                  {idea.link ? <IdeaLink link={idea.link} className="-my-2 text-[15px]" /> : null}
                  {idea.bookAhead ? <p className="text-sm text-tint">Book ahead</p> : null}
                </div>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon" className="-my-1 -mr-2 text-muted-foreground" aria-label={`Actions for ${idea.title}`}>
                      <MoreHorizontal className="size-5" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => open(idea.id)}>
                      <Pencil /> Edit
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onSelect={() => toggle.mutate({ tripId, ideaId: idea.id, title: idea.title, bookAhead: !idea.bookAhead })}
                    >
                      <Bookmark /> {idea.bookAhead ? "No need to book ahead" : "Mark to book ahead"}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      variant="destructive"
                      onSelect={() => remove.mutate({ tripId, ideaId: idea.id, title: idea.title })}
                    >
                      <Trash2 className="text-destructive" /> Remove
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </li>
            ),
          )}
        </ul>
      ) : editing !== "new" ? (
        <p className="text-muted-foreground">No ideas yet: things to do or see here, with a link if there is one.</p>
      ) : null}

      {editing === "new" ? (
        <IdeaForm
          pending={add.isPending}
          error={add.error}
          onCancel={close}
          onSave={(input) => add.mutate({ tripId, placeId: stop.placeId, input: input as IdeaInput })}
        />
      ) : (
        <Button variant="outline" className="self-start" onClick={() => open("new")}>
          <Plus /> Add an idea
        </Button>
      )}
    </div>
  );
}
