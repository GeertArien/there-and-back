import { describe, expect, it } from "vitest";
// Core's registry, read here in the test only: the app imports nothing of
// core's runtime, so the bundle stays free of it.
import { TOOLS, isIssueCreateTool, isIssueSearchTool } from "@there-and-back/core";
import { TOOL_WORDING, toolWording } from "./wording";

describe("tool wording", () => {
  it("has a plain line for every tool in core's registry", () => {
    const missing = TOOLS.map((t) => t.name).filter((name) => !Object.hasOwn(TOOL_WORDING, name));
    expect(missing, "add these tools to TOOL_WORDING in assistant/wording.ts").toEqual([]);
  });

  it("speaks in plain words: no tool names, each line ends with an ellipsis", () => {
    for (const line of Object.values(TOOL_WORDING)) {
      expect(line).not.toMatch(/_/);
      expect(line).toMatch(/^[A-Z][^…]*…$/);
    }
  });

  it("names a tool server's tool, with plain words for web search and reading a page", () => {
    expect(toolWording("get_weather")).toBe("Using get_weather…");
    expect(toolWording("web_search")).toBe("Searching the web…");
    expect(toolWording("search_searxng_web_search")).toBe("Searching the web…");
    expect(toolWording("search_web_url_read")).toBe("Reading a web page…");
    expect(toolWording("not a tool name")).toBe("Working…");
  });

  it("names feature requests filed through a tool server's issue tools, by core's name rule", () => {
    expect(toolWording("github_create_issue")).toBe("Filing a feature request…");
    expect(toolWording("github__issue_write")).toBe("Filing a feature request…");
    expect(toolWording("github_search_issues")).toBe("Checking existing requests…");
    expect(toolWording("list_issues")).toBe("Checking existing requests…");
    expect(toolWording("add_issue_comment")).toBe("Using add_issue_comment…");
    // The web app repeats core's rule; the two must agree.
    const names = ["create_issue", "GitHub-Create_Issue", "issue_write", "search_issues", "gh.list_issues", "sub_issue_write", "update_issue", "recreate_issue", "create_issue_comment", "issue_read"];
    for (const name of names) {
      const expected = isIssueCreateTool(name) ? "Filing a feature request…" : isIssueSearchTool(name) ? "Checking existing requests…" : `Using ${name}…`;
      expect(toolWording(name), name).toBe(expected);
    }
  });

  it("is not fooled by object keys", () => {
    expect(toolWording("toString")).toBe("Using toString…");
    expect(toolWording("constructor")).toBe("Using constructor…");
  });
});
