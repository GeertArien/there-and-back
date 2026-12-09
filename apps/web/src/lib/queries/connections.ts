import { mutationOptions } from "@tanstack/react-query";
import { addConnection, moveConnection, removeConnection, updateConnection } from "@/lib/api";
import type { ConnectionInput, ConnectionPatch } from "@/lib/stop-types";
import { theConnection } from "@/lib/travel";
import type { ConnectionMode } from "@/lib/types";
import { done } from "./stops";

// Chosen connections (decision 59): a ferry, car train, flight, train or
// coach in an itinerary's sequence. Like every change, each refetches the
// trip before it resolves and its notice offers Undo.

interface ConnectionVars {
  tripId: string;
  connectionId: string;
  mode: ConnectionMode;
  name: string;
}

/** add_connection: at the end, at a position, or next to a stop. Errors show in the sheet. */
export const addConnectionMutation = mutationOptions({
  mutationKey: ["add_connection"],
  mutationFn: ({ itineraryId, input }: { tripId: string; itineraryId: string; itineraryName: string; input: ConnectionInput }) =>
    addConnection(itineraryId, input),
  meta: { inlineErrors: true },
  onSuccess: (result, vars, _ctx, { client }) =>
    done(client, vars.tripId, `Added ${theConnection(vars.input)} to "${vars.itineraryName}".`, result.changeId, result.notices),
});

/** update_connection from the sheet: only what changed is sent. Errors show in the sheet. */
export const updateConnectionMutation = mutationOptions({
  mutationKey: ["update_connection"],
  mutationFn: ({ connectionId, patch }: ConnectionVars & { patch: ConnectionPatch }) => updateConnection(connectionId, patch),
  meta: { inlineErrors: true },
  onSuccess: (result, vars, _ctx, { client }) =>
    done(
      client,
      vars.tripId,
      `Saved ${theConnection({ mode: vars.patch.mode ?? vars.mode, name: vars.patch.name ?? vars.name })}.`,
      result.changeId,
      result.notices,
    ),
});

/** move_connection to a position that counts stops and connections together. Errors are a toast. */
export const moveConnectionMutation = mutationOptions({
  mutationKey: ["move_connection"],
  mutationFn: ({ connectionId, position }: ConnectionVars & { position: number }) => moveConnection(connectionId, { position }),
  onSuccess: (result, vars, _ctx, { client }) =>
    done(client, vars.tripId, `Moved ${theConnection(vars)}.`, result.changeId, result.notices),
});

/** remove_connection, after the screen has asked. */
export const removeConnectionMutation = mutationOptions({
  mutationKey: ["remove_connection"],
  mutationFn: ({ connectionId }: ConnectionVars) => removeConnection(connectionId),
  onSuccess: (result, vars, _ctx, { client }) =>
    done(client, vars.tripId, `Removed ${theConnection(vars)}.`, result.changeId, result.notices),
});
