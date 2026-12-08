import { useState } from "react";
import { Link, useLocation, useParams } from "react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Pencil, Users } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { BriefForm } from "@/components/BriefForm";
import { BriefReadout } from "@/components/BriefReadout";
import { LoadState } from "@/components/LoadState";
import { Collage } from "@/components/pictures/Collage";
import { tripQuery, updateBriefMutation } from "@/lib/queries/trips";
import { sharingLine, sharingPath } from "@/lib/sharing";
import type { TripDetail } from "@/lib/types";
import { cn } from "@/lib/utils";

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
    <section aria-labelledby="brief-heading" className="flex w-full max-w-2xl flex-col gap-6">
      {/* The segmented control above already says where we are. */}
      <h2 id="brief-heading" className="sr-only">
        {editing ? "Edit the brief" : "Brief"}
      </h2>
      {!editing ? (
        <div className="-my-2 flex items-center gap-2">
          <SharingLink trip={trip.data} />
          <Button variant="ghost" className="-mr-3 ml-auto" onClick={() => setEditing(true)} aria-label="Edit the brief">
            <Pencil /> Edit
          </Button>
        </div>
      ) : null}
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
        <>
          {/* The trip's places in pictures, larger than on the trips list, with who made them. */}
          <Collage images={trip.data.cover} credits className="h-36 sm:h-44" />
          <BriefReadout trip={trip.data} />
        </>
      )}
    </section>
  );
}

/**
 * Signed in (decision 51): who the trip is shared with, leading to its
 * Sharing page. Nothing in single-user mode, where every trip is everyone's.
 */
function SharingLink({ trip }: { trip: TripDetail }) {
  const location = useLocation();
  if (trip.role === null) return null;
  const line = sharingLine(trip) ?? (trip.role === "owner" ? "Share this trip" : "Sharing");
  return (
    <Link
      to={sharingPath(trip.id)}
      state={{ from: location.pathname, label: "Brief" }}
      aria-label={`Sharing: ${line}`}
      className={cn(buttonVariants({ variant: "ghost" }), "-ml-3 min-w-0 px-3 font-normal text-muted-foreground")}
    >
      <Users className="size-4" aria-hidden />
      <span className="truncate">{line}</span>
    </Link>
  );
}
