import { mutationOptions, queryOptions } from "@tanstack/react-query";
import {
  createAccessToken,
  leaveTrip,
  listAccessTokens,
  listUsers,
  revokeAccessToken,
  shareTrip,
  unshareTrip,
} from "@/lib/api";
import { invalidateTrip } from "./keys";

// Sharing and personal access tokens (decision 51). The members come with
// the trip itself (`get_trip` has `role` and `members`), so they follow live
// changes like the rest of it; only the people to pick from and the tokens
// are queries of their own.

export const USERS_KEY = ["users"] as const;
export const TOKENS_KEY = ["access-tokens"] as const;

/** list_users: everyone who has signed in once, for the share picker. */
export const usersQuery = queryOptions({
  queryKey: USERS_KEY,
  queryFn: ({ signal }) => listUsers(signal),
});

/**
 * share_trip and unshare_trip. The Sharing page shows a refusal (`forbidden`,
 * `not_found`) next to the list in the server's own words, so no toast.
 */
export const shareMutation = mutationOptions({
  mutationKey: ["share_trip"],
  mutationFn: ({ tripId, username }: { tripId: string; username: string }) => shareTrip(tripId, username),
  meta: { inlineErrors: true },
  onSuccess: (_result, { tripId }, _ctx, { client }) => invalidateTrip(client, tripId),
});

export const unshareMutation = mutationOptions({
  mutationKey: ["unshare_trip"],
  mutationFn: ({ tripId, userId }: { tripId: string; userId: string }) => unshareTrip(tripId, userId),
  meta: { inlineErrors: true },
  onSuccess: (_result, { tripId }, _ctx, { client }) => invalidateTrip(client, tripId),
});

/** leave_trip; the page moves to the trips list itself (lib/access.ts `leftTrip`). */
export const leaveMutation = mutationOptions({
  mutationKey: ["leave_trip"],
  mutationFn: (tripId: string) => leaveTrip(tripId),
  meta: { inlineErrors: true },
});

/** Your personal access tokens (Settings → Access tokens). */
export const tokensQuery = queryOptions({
  queryKey: TOKENS_KEY,
  queryFn: ({ signal }) => listAccessTokens(signal),
});

export const createTokenMutation = mutationOptions({
  mutationKey: ["create_access_token"],
  mutationFn: (name: string) => createAccessToken(name),
  meta: { inlineErrors: true },
  onSuccess: (_result, _name, _ctx, { client }) => client.invalidateQueries({ queryKey: TOKENS_KEY }),
});

export const revokeTokenMutation = mutationOptions({
  mutationKey: ["revoke_access_token"],
  mutationFn: (id: string) => revokeAccessToken(id),
  onSuccess: (_result, _id, _ctx, { client }) => client.invalidateQueries({ queryKey: TOKENS_KEY }),
});
