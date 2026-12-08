import { useEffect, useId, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { LoadState } from "@/components/LoadState";
import { SUBHEADING } from "@/components/settings/SettingsSection";
import { errorMessage } from "@/lib/api";
import type { MemberCompact, TripDetail, UserListItem } from "@/lib/types";
import { leftTrip } from "@/lib/access";
import { leaveMutation, shareMutation, unshareMutation, usersQuery } from "@/lib/queries/sharing";
import { tripQuery } from "@/lib/queries/trips";
import { ownerOf, quotedTitle } from "@/lib/sharing";
import { authStore } from "@/lib/stores/auth";
import { useStore } from "@/lib/stores/store";
import { toast } from "@/lib/stores/toast";
import { tripPath } from "@/lib/views";
import { BackLink } from "@/screens/stop/BackLink";

/**
 * Who the trip is shared with, `/trips/:tripId/route/sharing` (decision 52),
 * opened from the line at the top of the brief. A page, not a sheet: it is a
 * place to come back to (decision 45). The owner adds people who have signed
 * in once and removes them; anyone else reads the list and can leave. The
 * members come with the trip, so the list follows live changes.
 */
export function SharingScreen() {
  const { tripId = "" } = useParams();
  const trip = useQuery(tripQuery(tripId));
  const signedIn = useStore(authStore, (s) => s.mode === "oidc");
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [tripId]);

  return (
    <div className="flex w-full max-w-2xl flex-col gap-4">
      <BackLink tripId={tripId} fallback={{ to: tripPath(tripId, "route", "brief"), label: "Brief" }} />
      <section aria-labelledby="sharing-heading" className="flex flex-col gap-6">
        <h2 id="sharing-heading" className="font-display text-2xl">
          Sharing
        </h2>
        {!signedIn ? (
          <p className="text-muted-foreground">This server runs without sign-in: everyone with its access token sees every trip.</p>
        ) : trip.data ? (
          <SharingBody trip={trip.data} />
        ) : (
          <LoadState query={trip} what="the trip" />
        )}
      </section>
    </div>
  );
}

function SharingBody({ trip }: { trip: TripDetail }) {
  const me = useStore(authStore, (s) => s.user);
  const owner = ownerOf(trip.members);
  const isOwner = trip.role === "owner";
  const [removing, setRemoving] = useState<MemberCompact | null>(null);
  const share = useMutation(shareMutation);
  const unshare = useMutation(unshareMutation);
  // The last refusal, from whichever action it was, in the server's words.
  const failed = [share, unshare].find((m) => m.isError);

  return (
    <div className="flex flex-col gap-8">
      <p className="text-muted-foreground">
        {isOwner
          ? "Everyone you share this trip with can see and change all of it. Only you can share it or stop sharing it."
          : `${owner?.displayName ?? "Its owner"} owns this trip. Everyone it is shared with can see and change all of it; only the owner can share it or stop sharing it.`}
      </p>

      <ul className="flex flex-col divide-y divide-border border-y" aria-label="Shared with">
        {trip.members.map((m) => (
          <li key={m.userId} className="flex min-h-11 items-center gap-3 py-3">
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="font-medium break-words">{m.displayName}</span>
              <span className="text-sm text-muted-foreground">
                {[m.username, m.role === "owner" ? "owner" : null, m.userId === me?.id ? "you" : null].filter(Boolean).join(" · ")}
              </span>
            </span>
            {isOwner && m.role !== "owner" ? (
              <Button
                variant="ghost"
                className="-mr-3 text-muted-foreground"
                aria-label={`Stop sharing with ${m.displayName}`}
                onClick={() => {
                  share.reset();
                  unshare.reset();
                  setRemoving(m);
                }}
              >
                Remove
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {isOwner && trip.members.length < 2 ? <p className="-mt-4 text-sm text-muted-foreground">Only you can see this trip.</p> : null}

      {failed ? (
        <p role="alert" className="text-sm text-attention">
          {errorMessage(failed.error)}
        </p>
      ) : null}

      {isOwner ? (
        <ShareWith
          trip={trip}
          pending={share.isPending}
          onShare={(user) => {
            unshare.reset();
            share.mutate(
              { tripId: trip.id, username: user.username },
              { onSuccess: () => toast.info(`Shared with ${user.displayName}`) },
            );
          }}
        />
      ) : (
        <LeaveTrip trip={trip} ownerName={owner?.displayName ?? null} />
      )}

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={`Stop sharing with ${removing?.displayName ?? ""}?`}
        description={`${removing?.displayName ?? "They"} will no longer see or change ${quotedTitle(trip.title)}, also not if it is open on their screen now. This cannot be undone; you can share it with them again later.`}
        confirmLabel="Stop sharing"
        destructive
        onConfirm={() => {
          if (!removing) return;
          const who = removing;
          unshare.mutate(
            { tripId: trip.id, userId: who.userId },
            { onSuccess: () => toast.info(`${who.displayName} no longer has this trip`) },
          );
        }}
      />
    </div>
  );
}

/** The owner's picker: people who have signed in once and do not have the trip yet. */
function ShareWith({ trip, pending, onShare }: { trip: TripDetail; pending: boolean; onShare: (user: UserListItem) => void }) {
  const id = useId();
  const users = useQuery(usersQuery);
  const members = new Set(trip.members.map((m) => m.userId));
  const candidates = users.data?.filter((u) => !members.has(u.id)) ?? [];

  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h3 id={id} className={SUBHEADING}>
        Share with
      </h3>
      {!users.data ? (
        <LoadState query={users} what="the people you can share with" />
      ) : candidates.length ? (
        <ul className="flex flex-col divide-y divide-border border-y" aria-label="People to share with">
          {candidates.map((u) => (
            <li key={u.id} className="flex min-h-11 items-center gap-3 py-3">
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="font-medium break-words">{u.displayName}</span>
                <span className="text-sm text-muted-foreground">{u.username}</span>
              </span>
              <Button variant="outline" disabled={pending} aria-label={`Share with ${u.displayName}`} onClick={() => onShare(u)}>
                Share
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground">
          Nobody else to pick yet. Someone has to sign in to this app once before a trip can be shared with them.
        </p>
      )}
    </section>
  );
}

/** A member's way out: confirmed, then to the trips list. */
function LeaveTrip({ trip, ownerName }: { trip: TripDetail; ownerName: string | null }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [asking, setAsking] = useState(false);
  const leave = useMutation({
    ...leaveMutation,
    onSuccess: () => {
      leftTrip(client, trip.id);
      void navigate("/trips", { replace: true, state: { notice: `You left ${quotedTitle(trip.title)}.` } });
    },
  });

  return (
    <div className="flex flex-col gap-3">
      {leave.isError ? (
        <p role="alert" className="text-sm text-attention">
          {errorMessage(leave.error)}
        </p>
      ) : null}
      <Button variant="outline" className="w-full sm:w-auto sm:self-start" disabled={leave.isPending} onClick={() => setAsking(true)}>
        {leave.isPending ? "Leaving…" : "Leave this trip"}
      </Button>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={`Leave ${quotedTitle(trip.title)}?`}
        description={`It disappears from your trips. This cannot be undone; only ${ownerName ?? "its owner"} can share it with you again.`}
        confirmLabel="Leave"
        destructive
        onConfirm={() => leave.mutate(trip.id)}
      />
    </div>
  );
}
