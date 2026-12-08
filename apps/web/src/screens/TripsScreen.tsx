import { useId, useState, type FormEvent } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Plus, Settings } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LoadState } from "@/components/LoadState";
import { Collage } from "@/components/pictures/Collage";
import { nights, shortDate } from "@/lib/format";
import { createTripMutation, tripsQuery } from "@/lib/queries/trips";
import { SETTINGS_PATH } from "@/lib/settings-nav";
import { sharingLine } from "@/lib/sharing";
import type { TripListItem } from "@/lib/types";
import { cn } from "@/lib/utils";
import { tripPath } from "@/lib/views";

/** "From Antwerp · 21 nights · Sat 3 Jul 2027", from what the trip has so far. */
export function tripLine(trip: TripListItem): string {
  const parts = [
    trip.originName ? `From ${trip.originName}` : null,
    trip.totalNights !== null ? nights(trip.totalNights) : null,
    trip.startDate ? shortDate(trip.startDate, { year: true }) : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "Nothing planned yet";
}

/**
 * The trips. At `/` with exactly one trip it goes straight to that trip;
 * `/trips` always shows the list (the trip header's back link goes there).
 */
export function TripsScreen({ redirectSingle = false }: { redirectSingle?: boolean }) {
  const trips = useQuery(tripsQuery);
  // Why the app came here by itself, e.g. a trip that was open is no longer
  // shared with me (lib/access.ts): one calm sentence above the list.
  const notice = (useLocation().state as { notice?: unknown } | null)?.notice;

  if (redirectSingle && trips.data?.length === 1) {
    return <Navigate to={tripPath(trips.data[0]!.id)} replace />;
  }

  return (
    <main className="mx-auto flex w-full max-w-xl flex-col gap-8 px-5 pt-10 pb-24 md:max-w-2xl md:px-8 md:pt-14">
      <header className="flex items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h1 className="font-display text-3xl">There &amp; Back</h1>
          <p className="text-muted-foreground">Holidays, stop by stop.</p>
        </div>
        {/* Back from Settings comes to the list, also when it was opened at "/". */}
        <Link
          to={SETTINGS_PATH}
          state={{ from: "/trips" }}
          aria-label="Settings"
          className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "-mr-3 text-muted-foreground")}
        >
          <Settings className="size-5" />
        </Link>
      </header>

      {typeof notice === "string" && notice ? (
        <p role="status" className="-mb-2 rounded-md border border-input bg-card p-3">
          {notice}
        </p>
      ) : null}

      {trips.data ? (
        <>
          {trips.data.length > 0 ? (
            <ul className="flex flex-col divide-y divide-border border-y" aria-label="Trips">
              {trips.data.map((trip) => (
                <li key={trip.id}>
                  <Link
                    to={tripPath(trip.id)}
                    className="flex min-h-11 flex-col gap-0.5 py-4 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {/* The trip's places in a band of pictures; a trip without any looks as before. */}
                    <Collage images={trip.cover} className="mb-2.5 h-24 md:h-28" />
                    <span className="font-display text-xl">{trip.title}</span>
                    <span className="text-sm text-muted-foreground">{tripLine(trip)}</span>
                    {sharingLine(trip) ? <span className="text-sm text-muted-foreground">{sharingLine(trip)}</span> : null}
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground">No trips yet. Start one with a title; the rest can follow.</p>
          )}
          <NewTrip />
        </>
      ) : (
        <LoadState query={trips} what="the trips" />
      )}
    </main>
  );
}

/** "New trip": a title, then straight to the trip's brief. */
function NewTrip() {
  const id = useId();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const create = useMutation({
    ...createTripMutation,
    onSuccess: async (result, vars, ctx, meta) => {
      await createTripMutation.onSuccess?.(result, vars, ctx, meta);
      navigate(tripPath(result.trip.id, "route", "brief"));
    },
  });

  if (!open) {
    return (
      <Button variant="outline" className="self-start" onClick={() => setOpen(true)}>
        <Plus /> New trip
      </Button>
    );
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (title.trim()) create.mutate(title.trim());
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <Label htmlFor={id}>Title of the new trip</Label>
      <Input
        id={id}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="Summer in the UK"
        autoFocus
        autoComplete="off"
      />
      <div className="flex gap-2">
        <Button type="submit" disabled={!title.trim() || create.isPending}>
          {create.isPending ? "Creating…" : "Create"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            setOpen(false);
            setTitle("");
          }}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
