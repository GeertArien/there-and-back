import { queryOptions } from "@tanstack/react-query";
import { getAssistantStatus, listConversations } from "@/lib/api";

export const ASSISTANT_STATUS_KEY = ["assistant"] as const;

/**
 * Whether the server has an AI provider, and the flows the chat can start.
 * It changes only in Settings → AI (which loads it again after every change)
 * or on the server: read once, and again after a 503 from the chat.
 */
export const assistantStatusQuery = queryOptions({
  queryKey: ASSISTANT_STATUS_KEY,
  queryFn: ({ signal }) => getAssistantStatus(signal),
  staleTime: Infinity,
});

/**
 * The trip's conversations, newest first (decision 58). Not under the
 * trip's key: a change to the trip does not change them. Live
 * `conversation` events and the chat's own requests refetch it.
 */
export const conversationsKey = (tripId: string) => ["conversations", tripId] as const;

export const conversationsQuery = (tripId: string) =>
  queryOptions({
    queryKey: conversationsKey(tripId),
    queryFn: ({ signal }) => listConversations(tripId, signal).then((r) => r.conversations),
  });
