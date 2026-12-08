// The tool contracts from docs/decisions.md ("Tool contracts"). One registry
// of ToolDefs is the whole API surface: REST, MCP and the in-app assistant
// all read it, and all run a tool through `runTool` so they report errors
// the same way.
import type { z } from "zod";
import { GeoUnavailableError } from "../geo/types.js";
import type { Services } from "../services/types.js";

/**
 * Who is calling (decision 8; users since decision 51). `label` is what the
 * change log shows. `userId` is the signed-in user the call acts for: their
 * access decides which trips the call can see. Without it the call is made
 * in single-user mode, where everyone with the shared token sees every trip.
 */
export interface Actor { kind: "person" | "ai"; label: string; userId?: string }
export interface ToolContext {
  services: Services;
  actor: Actor;
  /**
   * Called by `runTool` with an unexpected error (not a ToolError, not a
   * GeoUnavailableError) before it answers the generic `internal` outcome.
   * Core has no logger of its own, so each adapter passes one that logs; the
   * caller only ever sees the generic message.
   */
  onError?: (tool: string, error: unknown) => void;
}
export interface ToolDef {
  name: string;                 // snake_case, the MCP tool name
  title: string;
  description: string;          // written for an LLM
  input: z.ZodObject<z.ZodRawShape>;
  mutates: boolean;
  /** REST binding. `:params` in the path are input keys. */
  rest: { method: "GET" | "POST" | "PATCH" | "DELETE"; path: string };
  run(ctx: ToolContext, input: unknown): Promise<unknown>;
}
/**
 * `tool_error` only comes from a tool server's tool that answered with an
 * error of its own (decision 53); the registry's tools never use it.
 */
export type ToolErrorCode = "invalid_input" | "not_found" | "forbidden" | "conflict" | "unavailable" | "internal" | "tool_error";
export type ToolOutcome =
  | { ok: true; result: unknown }
  | { ok: false; error: { code: ToolErrorCode; message: string; details?: unknown } };

/**
 * Thrown by a tool (or the services under it) for an error the caller should
 * see as is: its code and message reach the client unchanged.
 */
export class ToolError extends Error {
  override name = "ToolError";
  constructor(
    readonly code: ToolErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

/**
 * Runs one tool by name: validates the input against the tool's schema, runs
 * it, and turns every failure into a structured outcome. It never throws, so
 * each adapter only has to map an outcome to its own wire format.
 */
export async function runTool(
  tools: ToolDef[],
  name: string,
  rawInput: unknown,
  ctx: ToolContext,
): Promise<ToolOutcome> {
  const tool = tools.find((t) => t.name === name);
  if (!tool) {
    return { ok: false, error: { code: "not_found", message: `Unknown tool: ${name}.` } };
  }

  const parsed = tool.input.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "invalid_input",
        message: `The input for ${name} is not valid.`,
        details: parsed.error.issues,
      },
    };
  }

  try {
    // Every trip a call refers to is checked here, once, for every tool
    // (decision 51): a tool cannot forget it. Single-user mode (no user)
    // sees every trip and skips the check.
    if (ctx.actor.userId !== undefined) await ctx.services.access.checkInput(ctx.actor, parsed.data);
    return { ok: true, result: await tool.run(ctx, parsed.data) };
  } catch (err) {
    if (err instanceof ToolError) {
      return {
        ok: false,
        error: {
          code: err.code,
          message: err.message,
          ...(err.details === undefined ? {} : { details: err.details }),
        },
      };
    }
    if (err instanceof GeoUnavailableError) {
      return {
        ok: false,
        error: {
          code: "unavailable",
          message: err.message || "The routing or geocoding service is not available.",
        },
      };
    }
    // Anything else is a bug or an outage we did not anticipate. The caller
    // (often an LLM) gets a generic message, so no stack trace or internals
    // leak out; the adapter's onError is where the real error is logged. A
    // failing logger must not turn the outcome into a throw.
    try {
      ctx.onError?.(name, err);
    } catch {
      // Ignored on purpose; see above.
    }
    return {
      ok: false,
      error: { code: "internal", message: `Something went wrong while running ${name}.` },
    };
  }
}
