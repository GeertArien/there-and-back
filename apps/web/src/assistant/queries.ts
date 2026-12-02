import { queryOptions } from "@tanstack/react-query";
import { getAssistantStatus } from "@/lib/api";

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
