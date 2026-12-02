import { useState } from "react";
import { useParams } from "react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { BriefForm } from "@/components/BriefForm";
import { BriefReadout } from "@/components/BriefReadout";
import { LoadState } from "@/components/LoadState";
import { tripQuery, updateBriefMutation } from "@/lib/queries/trips";

/** The brief: readable first, with Edit turning it into a form that saves through update_brief. */
export function BriefSection() {
  const { tripId = "" } = useParams();
  const trip = useQuery(tripQuery(tripId));
  const [editing, setEditing] = useState(false);
  const save = useMutation({
    ...updateBriefMutation,
    onSuccess: async (result, vars, ctx, meta) => {
      await updateBriefMutation.onSuccess?.(result, vars, ctx, meta);
      setEditing(false);
    },
  });

  if (!trip.data) return <LoadState query={trip} what="the brief" />;

  return (
    <section aria-labelledby="brief-heading" className="flex flex-col gap-6">
      <div className="flex items-center justify-between gap-3">
        <h2 id="brief-heading" className="text-sm font-medium tracking-wide text-muted-foreground uppercase">
          {editing ? "Edit the brief" : "Brief"}
        </h2>
        {!editing ? (
          <Button variant="ghost" className="-mr-3" onClick={() => setEditing(true)}>
            <Pencil /> Edit
          </Button>
        ) : null}
      </div>
      {editing ? (
        <BriefForm
          trip={trip.data}
          pending={save.isPending}
          error={save.error}
          onSave={(patch) => save.mutate({ tripId, patch })}
          onCancel={() => {
            save.reset();
            setEditing(false);
          }}
        />
      ) : (
        <BriefReadout trip={trip.data} />
      )}
    </section>
  );
}
