import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { runTool, type Actor, type Services, type ToolDef } from "@there-and-back/core";

/**
 * A prompt (a "flow" in core: brief_interview, generate_options). Declared
 * here by shape rather than imported, so this package builds before core has
 * its flows; core's `Flow` is meant to be structurally the same, so the
 * registry passes straight in.
 */
export interface PromptDef {
  name: string;
  title: string;
  description: string;
  arguments: { name: string; description: string; required: boolean }[];
  render(args: Record<string, string>): string;
}

export interface McpServerOptions {
  /** The tool registry: every entry becomes one MCP tool. */
  tools: ToolDef[];
  /** Handed to every tool run as `ctx.services`. */
  services: Services;
  /** Every entry becomes one MCP prompt. */
  prompts?: PromptDef[];
  /**
   * Who is calling, for the change log (decision 8): the client's name when
   * it is known, as over /api/mcp, where it comes from `initialize`.
   */
  actorLabel?: string;
  /**
   * The signed-in user the client acts for (sign-in mode, decision 51): the
   * owner of the personal token over /api/mcp, or `--user` for the stdio
   * program. It sees and changes only that user's trips. Absent in
   * single-user mode.
   */
  userId?: string;
  /**
   * Told about unexpected errors in a tool (see core's `ToolContext`), which
   * the client only sees as a generic `internal` error. The stdio program
   * must log to stderr here: stdout carries the protocol.
   */
  onError?: (tool: string, error: unknown) => void;
}

/** A tool answer as one text item with the JSON, which every client can read. */
function text(value: unknown, isError = false) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

/**
 * The MCP server, without a transport, so the stdio program, the server's
 * /api/mcp route and tests can all connect it their own way.
 *
 * It is generic over the tool registry and knows no tool by name: each entry
 * is registered with its own name, title, description and zod input shape,
 * and every call goes through core's `runTool`, so errors come back in the
 * same structured form as over REST.
 *
 * Note that the SDK checks the arguments against the input shape itself
 * before our handler runs, and answers a mismatch with its own error text.
 * `runTool` then parses the already parsed arguments once more, so core's
 * schemas need to accept their own output (true for plain schemas, defaults
 * and coercions).
 */
export function buildMcpServer(options: McpServerOptions): McpServer {
  const server = new McpServer({ name: "there-and-back", version: "0.0.0" });
  const actor: Actor = {
    kind: "ai",
    label: options.actorLabel ?? "MCP client",
    ...(options.userId ? { userId: options.userId } : {}),
  };

  for (const tool of options.tools) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.input.shape,
        annotations: { title: tool.title, readOnlyHint: !tool.mutates },
      },
      async (args: Record<string, unknown>) => {
        const outcome = await runTool(options.tools, tool.name, args, {
          services: options.services,
          actor,
          ...(options.onError ? { onError: options.onError } : {}),
        });
        return outcome.ok ? text(outcome.result) : text({ error: outcome.error }, true);
      },
    );
  }

  for (const prompt of options.prompts ?? []) {
    // MCP prompt arguments are always strings; the shape only says which
    // are required and what each means.
    const argsSchema = Object.fromEntries(
      prompt.arguments.map((arg) => {
        const base = z.string().describe(arg.description);
        return [arg.name, arg.required ? base : base.optional()];
      }),
    );
    server.registerPrompt(
      prompt.name,
      { title: prompt.title, description: prompt.description, argsSchema },
      (args: Record<string, string | undefined>) => {
        // Leave out arguments the client did not send, so render sees only strings.
        const given = Object.fromEntries(
          Object.entries(args).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
        );
        return {
          messages: [{ role: "user" as const, content: { type: "text" as const, text: prompt.render(given) } }],
        };
      },
    );
  }

  return server;
}
