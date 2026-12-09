import { changeTools } from "./change-tools.js";
import { connectionTools } from "./connection-tools.js";
import { itineraryTools } from "./itinerary-tools.js";
import { memberTools } from "./member-tools.js";
import { placeTools } from "./place-tools.js";
import { stopTools } from "./stop-tools.js";
import { tripTools } from "./trip-tools.js";
import type { ToolDef } from "./types.js";

/**
 * The tool registry: the whole API surface. REST registers one route per
 * entry from `rest`, MCP one tool per entry, and the in-app assistant hands
 * the same entries to the model.
 */
export const TOOLS: ToolDef[] = [...tripTools, ...itineraryTools, ...stopTools, ...connectionTools, ...placeTools, ...changeTools, ...memberTools];
