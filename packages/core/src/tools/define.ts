import type { z } from "zod";
import type { ToolContext, ToolDef } from "./types.js";

/**
 * Declares a tool with a typed `run`: `runTool` has already parsed the input
 * with `input`, so `run` receives the schema's output type.
 */
export function defineTool<S extends z.ZodObject<z.ZodRawShape>>(
  def: Omit<ToolDef, "input" | "run"> & {
    input: S;
    run(ctx: ToolContext, input: z.output<S>): Promise<unknown>;
  },
): ToolDef {
  return {
    ...def,
    run: (ctx, input) => def.run(ctx, input as z.output<S>),
  };
}
