import { MutationObserver, type QueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/stores/toast";
import { undoMutation } from "./changes";

/**
 * The success notice of a change, with Undo for exactly that change. Undo
 * runs `undo_last_change` with the change's id, through the app's undo
 * mutation: on success the trip refetches and a notice says what was undone;
 * refused because a later change touched the same itinerary, the server's
 * message is the error toast.
 */
export function offerUndo(client: QueryClient, tripId: string, message: string, changeId: string): void {
  toast.info(message, {
    label: "Undo",
    run: () => {
      void new MutationObserver(client, undoMutation).mutate({ tripId, changeId }).catch(() => {
        // Shown by the mutation cache's error toast.
      });
    },
  });
}
