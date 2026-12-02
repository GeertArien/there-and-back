// Settings → AI is deliberately outside the tool registry (decision 42): an
// LLM, through MCP or the in-app assistant, must not change where the owners'
// data is sent or read anything about the keys.
import { describe, expect, it } from "vitest";
import { TOOLS } from "./index.js";

describe("the tool registry", () => {
  it("has no tool for the AI settings", () => {
    for (const tool of TOOLS) {
      expect(tool.name).not.toMatch(/setting|provider|secret|api_?key|model/i);
      expect(tool.rest.path).not.toMatch(/ai-settings/);
    }
  });
});
