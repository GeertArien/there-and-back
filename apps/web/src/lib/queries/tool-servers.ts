import { mutationOptions, queryOptions } from "@tanstack/react-query";
import {
  addToolServer,
  getToolServers,
  removeToolServer,
  updateToolServer,
  type ToolServerInput,
  type ToolServerView,
} from "@/lib/api";

/**
 * Settings → Tool servers (decision 53). Like Settings → AI, the server
 * checks every change, so edits wait for its answer, and the list loads
 * again afterwards. The chat picks a change up by itself on its next
 * message; nothing here has to tell it.
 */
export const TOOL_SERVERS_KEY = ["tool-servers"] as const;

export const toolServersQuery = queryOptions({
  queryKey: TOOL_SERVERS_KEY,
  queryFn: ({ signal }) => getToolServers(signal),
});

/** The form's own state: what is typed, never what is saved. */
export interface ToolServerForm {
  name: string;
  url: string;
  /** Typed in this sheet; "" means nothing typed. */
  apiKey: string;
  /** "Remove key" was pressed (and no new key typed). */
  removeKey: boolean;
}

/**
 * What the form sends. The key is write-only: sent only when one was typed,
 * as null when "Remove key" was pressed, and left out otherwise, which keeps
 * the saved one.
 */
export function toolServerInput(form: ToolServerForm): ToolServerInput {
  const key = form.apiKey.trim();
  return {
    name: form.name.trim(),
    url: form.url.trim(),
    ...(key ? { apiKey: key } : form.removeKey ? { apiKey: null } : {}),
  };
}

export type ToolServerSave = { id?: string; input: ToolServerInput };

/** Add or change a server; errors show in the sheet, next to the fields. */
export const saveToolServerMutation = mutationOptions<ToolServerView, Error, ToolServerSave>({
  mutationKey: ["tool-servers", "save"],
  mutationFn: ({ id, input }) => (id ? updateToolServer(id, input) : addToolServer(input)),
  meta: { inlineErrors: true },
  onSuccess: (_saved, _vars, _ctx, { client }) => client.invalidateQueries({ queryKey: TOOL_SERVERS_KEY }),
});

/** The switch in the list: on or off, nothing else. */
export const enableToolServerMutation = mutationOptions<ToolServerView, Error, { id: string; enabled: boolean }>({
  mutationKey: ["tool-servers", "enable"],
  mutationFn: ({ id, enabled }) => updateToolServer(id, { enabled }),
  onSuccess: (_saved, _vars, _ctx, { client }) => client.invalidateQueries({ queryKey: TOOL_SERVERS_KEY }),
});

export const removeToolServerMutation = mutationOptions<void, Error, ToolServerView>({
  mutationKey: ["tool-servers", "remove"],
  mutationFn: (server) => removeToolServer(server.id),
  onSuccess: (_void, _server, _ctx, { client }) => client.invalidateQueries({ queryKey: TOOL_SERVERS_KEY }),
});

/** Host and path, for the server's line in the list. */
export function hostOf(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.host + (parsed.pathname === "/" ? "" : parsed.pathname);
  } catch {
    return url;
  }
}

/**
 * The state line in the list, in a sentence: off, unreachable and why, the
 * tools it offers, or not contacted yet. A key that cannot be used comes
 * first, since nothing else works without it.
 */
export function statusLine(server: Pick<ToolServerView, "enabled" | "status" | "keyProblem">): { text: string; attention: boolean } {
  if (server.keyProblem) return { text: server.keyProblem, attention: true };
  if (!server.enabled) return { text: "Off: the assistant does not use it.", attention: false };
  const { state, message, tools } = server.status;
  if (state === "unreachable") return { text: `Unreachable. ${message ?? ""}`.trim(), attention: true };
  if (state === "ok") {
    if (!tools.length) return { text: "Reachable, but it offers no tools the assistant can use.", attention: true };
    return { text: `Tools: ${tools.join(", ")}`, attention: false };
  }
  return { text: "Not contacted yet. Test it, or it is tried on the next chat message.", attention: false };
}
