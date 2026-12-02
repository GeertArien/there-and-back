import { mutationOptions, queryOptions } from "@tanstack/react-query";
import { listChanges, undoChange } from "@/lib/api";
import { toast } from "@/lib/stores/toast";
import { invalidateTrip, queryKeys } from "./keys";

/** list_changes: the trip's recent changes, newest first. */
export const changesQuery = (tripId: string, limit = 20) =>
  queryOptions({
    queryKey: [...queryKeys.changes(tripId), limit] as const,
    queryFn: ({ signal }) => listChanges(tripId, limit, signal),
  });

/** undo_last_change: the newest live change, or the one given. */
export const undoMutation = mutationOptions({
  mutationKey: ["undo_last_change"],
  mutationFn: ({ tripId, changeId }: { tripId: string; changeId?: string }) => undoChange(tripId, changeId),
  onSuccess: async (result, { tripId }, _ctx, { client }) => {
    await invalidateTrip(client, tripId);
    toast.info(`Undid: ${result.undone.summary}.`);
  },
});
