// The assistant's agent loop, our own code and no framework (after
// clock-compass's runAgent): ask the provider for a turn, run the tool calls
// through the registry (or, for a tool from a tool server, through that
// server), feed the results back, until a turn has no tool calls, the step
// limit is reached or the run is aborted.
import type { AgentMessage, AiProvider, AssistantTurnEvent, ToolResultMessage } from "../ai/provider.js";
import type { Services } from "../services/types.js";
import { guardIssueCall } from "../tool-servers/issue-tools.js";
import type { RemoteTools } from "../tool-servers/live.js";
import { TOOLS } from "../tools/index.js";
import { runTool, type Actor, type ToolDef, type ToolOutcome } from "../tools/types.js";
import { featureRequestPrompt, type FeatureRequestsSetup } from "./prompt.js";
import { toolSpecs } from "./tool-specs.js";

export type DoneReason = "end" | "step-limit" | "max_tokens" | "refusal" | "aborted" | "other";

/** What the loop reports while it runs, in order. */
export type AssistantEvent =
  | { type: "text"; delta: string }
  | { type: "tool-call"; id: string; name: string; args: unknown }
  | { type: "tool-result"; id: string; name: string; ok: boolean; error?: { code: string; message: string } }
  /** A mutating tool made a change; the UI shows `summary` with an undo button. */
  | { type: "change"; changeId: string; summary: string; toolCallId: string }
  /** A message appended to the conversation (assistant turns and tool results); keep them for the next run. */
  | { type: "message"; message: AgentMessage }
  | { type: "done"; reason: DoneReason };

/** The in-app assistant acts as this actor in the change log (decision 8). */
export const ASSISTANT_ACTOR: Actor = { kind: "ai", label: "Assistant" };

/** Model turns per run, tool round-trips included. Generating six itineraries and fixing them takes many. */
export const DEFAULT_MAX_STEPS = 40;
/** Longest tool result passed back to the model, in characters. */
export const DEFAULT_MAX_TOOL_RESULT_CHARS = 20_000;

export interface AssistantOptions {
  provider: AiProvider;
  services: Services;
  /** Defaults to the whole registry, TOOLS. */
  tools?: readonly ToolDef[];
  maxSteps?: number;
  /** Per turn; defaults to the provider's own setting. */
  maxTokens?: number;
  maxToolResultChars?: number;
  /**
   * Who the assistant acts as: `ASSISTANT_ACTOR` by default. In sign-in mode
   * the server passes the same label with the signed-in user's id, so the
   * assistant sees and changes only that person's trips (decision 51).
   */
  actor?: Actor;
  /**
   * Tools from the tool servers (decision 53), offered after the registry's.
   * They are the assistant's only: never in the registry, so never on REST
   * or /api/mcp. The caller opens and closes them around the run.
   */
  remote?: RemoteTools;
  /**
   * FEATURE_REQUESTS_REPO and who is asking (decision 54). Only this run
   * knows which tools the tool servers offer, so it adds the prompt's
   * feature-request section when one of them creates issues, and refuses
   * an issue-creating call aimed at any other repository before it is sent.
   */
  featureRequests?: FeatureRequestsSetup | null;
}

export interface AssistantRun {
  /** The fixed system prompt (see assistantPrompt). */
  system: string;
  /** The changing end of the system prompt: date, current trip. */
  systemTail?: string;
  /** The conversation so far, ending with the people's new message. */
  history: AgentMessage[];
  signal?: AbortSignal;
}

/**
 * Runs the assistant on a conversation. Provider errors propagate to the
 * caller (the chat route turns them into an error event); tool failures do
 * not: they go back to the model as error results so it can correct itself.
 */
export async function* runAssistant(options: AssistantOptions, run: AssistantRun): AsyncIterable<AssistantEvent> {
  const tools: ToolDef[] = [...(options.tools ?? TOOLS)];
  const registry = new Set(tools.map((t) => t.name));
  // The registry's tools first; a server's tool never takes one of their names.
  const remoteSpecs = options.remote ? await options.remote.tools({ reserved: registry, ...(run.signal ? { signal: run.signal } : {}) }) : [];
  const remoteNames = new Set(remoteSpecs.map((s) => s.name));
  const specs = [...toolSpecs(tools), ...remoteSpecs];
  const featureRequests = featureRequestPrompt(options.featureRequests, remoteSpecs.map((s) => s.name));
  const system = featureRequests ? `${run.system}\n\n${featureRequests.system}` : run.system;
  const systemTail = featureRequests ? [run.systemTail, featureRequests.tail].filter(Boolean).join("\n") : run.systemTail;
  const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;
  const maxChars = options.maxToolResultChars ?? DEFAULT_MAX_TOOL_RESULT_CHARS;
  const ctx = { services: options.services, actor: options.actor ?? ASSISTANT_ACTOR };
  const messages: AgentMessage[] = [...run.history];
  const aborted = () => run.signal?.aborted === true;

  for (let step = 0; step < maxSteps; step++) {
    if (aborted()) {
      yield { type: "done", reason: "aborted" };
      return;
    }

    let end: Extract<AssistantTurnEvent, { type: "turn-end" }> | undefined;
    for await (const event of options.provider.assistantTurn({
      system,
      ...(systemTail ? { systemTail } : {}),
      messages,
      tools: specs,
      ...(options.maxTokens ? { maxTokens: options.maxTokens } : {}),
      ...(run.signal ? { signal: run.signal } : {}),
    })) {
      if (event.type === "text") yield { type: "text", delta: event.delta };
      else end = event;
    }
    if (!end) throw new Error("The AI provider ended a turn without a result.");

    messages.push(end.message);
    yield { type: "message", message: end.message };

    // A truncated or refused turn may carry a cut-off tool call: never run it.
    if (end.stopReason === "max_tokens" || end.stopReason === "refusal") {
      yield { type: "done", reason: end.stopReason };
      return;
    }
    if (end.message.toolCalls.length === 0) {
      yield { type: "done", reason: end.stopReason === "end" ? "end" : "other" };
      return;
    }

    for (const call of end.message.toolCalls) {
      // Stop between calls too: a run of create_itinerary calls is long.
      if (aborted()) {
        yield { type: "done", reason: "aborted" };
        return;
      }
      yield { type: "tool-call", id: call.id, name: call.name, args: call.args };
      const outcome: ToolOutcome =
        options.remote && !registry.has(call.name) && remoteNames.has(call.name)
          ? await callRemote(options.remote, options.featureRequests, call.name, call.args, run.signal)
          : await runTool(tools, call.name, call.args, ctx);
      const result: ToolResultMessage = {
        role: "tool",
        toolCallId: call.id,
        name: call.name,
        content: capped(
          outcome.ok ? resultForModel(call.name, outcome.result, registry.has(call.name)) : JSON.stringify({ error: outcome.error }),
          maxChars,
        ),
        ...(outcome.ok ? {} : { isError: true }),
      };
      messages.push(result);
      yield outcome.ok
        ? { type: "tool-result", id: call.id, name: call.name, ok: true }
        : {
            type: "tool-result",
            id: call.id,
            name: call.name,
            ok: false,
            error: { code: outcome.error.code, message: outcome.error.message },
          };

      // Only the registry's tools change the trip; a tool server's never counts as one that does.
      const changeId = outcome.ok && tools.find((t) => t.name === call.name)?.mutates ? changeIdOf(outcome.result) : null;
      if (changeId) {
        const change = await options.services.changes.get(changeId);
        if (change) yield { type: "change", changeId, summary: change.summary, toolCallId: call.id };
      }
      yield { type: "message", message: result };
    }
  }
  yield { type: "done", reason: "step-limit" };
}

/** A tool server's tool, after the feature-request guard: a refused call is never sent. */
async function callRemote(
  remote: RemoteTools,
  featureRequests: FeatureRequestsSetup | null | undefined,
  name: string,
  args: unknown,
  signal: AbortSignal | undefined,
): Promise<ToolOutcome> {
  const refused = featureRequests ? guardIssueCall(name, args, featureRequests.repo) : null;
  return refused ?? remote.call(name, args, signal);
}

function changeIdOf(result: unknown): string | null {
  if (typeof result !== "object" || result === null) return null;
  const id = (result as { changeId?: unknown }).changeId;
  return typeof id === "string" ? id : null;
}

/** The keys that carry pictures of places (decision 55). */
const PICTURE_KEYS = new Set(["image", "images", "cover", "hiddenImages"]);
/** The tools whose pictures the model works with: choosing a cover, hiding one. */
const PICTURE_TOOLS = new Set(["get_place", "update_place", "refresh_place_images"]);

/**
 * A registry tool's result as the model reads it. Pictures are left out
 * except where the place's pictures are the point: each one is a few
 * hundred characters of URLs and credits the model has no use for, and
 * with them an itinerary or the places list no longer fits the result cap.
 * REST and MCP clients get the whole result. A tool server's result is
 * passed as it is.
 */
export function resultForModel(name: string, result: unknown, fromRegistry = true): string {
  if (!fromRegistry || PICTURE_TOOLS.has(name)) return JSON.stringify(result ?? null);
  return JSON.stringify(result ?? null, (key, value: unknown) => (PICTURE_KEYS.has(key) ? undefined : value));
}

/** Long results are cut, with a marker the model cannot miss. */
export function capped(json: string, max: number): string {
  if (json.length <= max) return json;
  return JSON.stringify({
    truncated: true,
    note: `The result was ${json.length} characters; only the first ${max} are shown. Ask for less, for example one itinerary with get_itinerary.`,
    partial: json.slice(0, max),
  });
}
