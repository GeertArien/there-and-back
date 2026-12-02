import { zodToJsonSchema } from "zod-to-json-schema";
import type { ToolSpec } from "../ai/provider.js";
import type { ToolDef } from "../tools/types.js";

/**
 * The registry's tools as the model sees them. The JSON Schema comes from
 * the same zod input that runTool validates against, converted with
 * `zod-to-json-schema` (the converter the MCP SDK and the REST routes use),
 * so the model, MCP clients and the OpenAPI document see one schema.
 */
export function toolSpecs(tools: readonly ToolDef[]): ToolSpec[] {
  return tools.map((tool) => {
    const { $schema: _ignored, ...schema } = zodToJsonSchema(tool.input, { $refStrategy: "none" }) as Record<string, unknown>;
    return { name: tool.name, description: tool.description, inputSchema: schema };
  });
}
