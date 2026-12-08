// Feature requests through a tool server's issue tools (decision 54): which
// names count, which repository a call names, and the guard that keeps an
// issue-creating call to FEATURE_REQUESTS_REPO.
import { describe, expect, it } from "vitest";
import { guardIssueCall, isIssueCreateTool, isIssueSearchTool, parseRepo, targetRepo } from "./issue-tools.js";

const allowed = { owner: "octo-org", repo: "there-and-back" };

describe("parseRepo", () => {
  it("reads owner/name as GitHub allows it", () => {
    expect(parseRepo("octo-org/there-and-back")).toEqual(allowed);
    expect(parseRepo(" a/b.c_d-e ")).toEqual({ owner: "a", repo: "b.c_d-e" });
  });

  it("refuses anything else", () => {
    for (const bad of ["", "octo-org", "a/b/c", "/repo", "owner/", "-owner/repo", "owner-/repo", "ow--ner/repo", "own er/repo", "owner/re po", "owner/..", "https://github.com/a/b", `${"a".repeat(40)}/b`]) {
      expect(parseRepo(bad), bad).toBeNull();
    }
  });
});

describe("the name rule", () => {
  it("knows the GitHub MCP server's issue-creating tools, with or without a gateway's prefix", () => {
    for (const name of ["create_issue", "issue_write", "github_create_issue", "github__issue_write", "GitHub-Create_Issue", "gh.issue_write"]) {
      expect(isIssueCreateTool(name), name).toBe(true);
    }
    for (const name of ["sub_issue_write", "github_sub_issue_write", "create_issue_comment", "add_issue_comment", "update_issue", "recreate_issue", "issue_read", "search_issues", "create_pull_request"]) {
      expect(isIssueCreateTool(name), name).toBe(false);
    }
  });

  it("knows the tools that search or list issues", () => {
    for (const name of ["search_issues", "list_issues", "github_search_issues", "gw-list_issues"]) expect(isIssueSearchTool(name), name).toBe(true);
    for (const name of ["create_issue", "research_issues", "list_issue_types", "search_code", "issue_read"]) expect(isIssueSearchTool(name), name).toBe(false);
  });
});

describe("targetRepo", () => {
  it("reads owner with repo, or one owner/name", () => {
    expect(targetRepo({ owner: "a", repo: "b", title: "x" })).toEqual({ owner: "a", repo: "b" });
    expect(targetRepo({ repository: "a/b" })).toEqual({ owner: "a", repo: "b" });
    expect(targetRepo({ repo: "a/b" })).toEqual({ owner: "a", repo: "b" });
    expect(targetRepo({ owner: "A", repo: "a/b" })).toEqual({ owner: "a", repo: "b" });
  });

  it("is null when there is none, or when it cannot be read for sure", () => {
    for (const args of [{}, null, "a/b", { title: "x" }, { owner: "a" }, { repo: "b" }, { owner: 1, repo: "b" }, { owner: "a", repo: "c/b" }, { owner: "a", repo: "b", repository: "a/c" }, { repository: "nope" }]) {
      expect(targetRepo(args), JSON.stringify(args)).toBeNull();
    }
  });
});

describe("guardIssueCall", () => {
  const create = { title: "Show the weather", body: "…", labels: ["from-app"] };

  it("lets an issue-creating call to the configured repository through, in any case", () => {
    expect(guardIssueCall("github_create_issue", { owner: "octo-org", repo: "there-and-back", ...create }, allowed)).toBeNull();
    expect(guardIssueCall("create_issue", { owner: "Octo-Org", repo: "There-And-Back", ...create }, allowed)).toBeNull();
    expect(guardIssueCall("issue_write", { method: "create", owner: "octo-org", repo: "there-and-back", ...create }, allowed)).toBeNull();
  });

  it("refuses one aimed at any other repository, with invalid_input", () => {
    for (const args of [
      { owner: "octo-org", repo: "other", ...create },
      { owner: "someone-else", repo: "there-and-back", ...create },
      { repository: "evil/there-and-back", ...create },
      { repo: "octo-org/elsewhere", ...create },
    ]) {
      const refused = guardIssueCall("github_create_issue", args, allowed);
      expect(refused, JSON.stringify(args)).toEqual({
        ok: false,
        error: { code: "invalid_input", message: "Not sent: feature requests can only be filed in octo-org/there-and-back, not in another repository." },
      });
    }
  });

  it("refuses one that names no repository or two, and one that would change an issue", () => {
    const unclear = 'Not sent: create_issue must name one repository, as owner "octo-org" and repo "there-and-back".';
    expect(guardIssueCall("create_issue", create, allowed)?.error.message).toBe(unclear);
    expect(guardIssueCall("create_issue", { owner: "octo-org", repo: "there-and-back", repository: "evil/x", ...create }, allowed)?.error.message).toBe(unclear);
    expect(guardIssueCall("issue_write", { method: "update", issue_number: 1, owner: "octo-org", repo: "there-and-back" }, allowed)?.error.code).toBe(
      "invalid_input",
    );
  });

  it("leaves every other tool alone", () => {
    expect(guardIssueCall("github_search_issues", { query: "repo:evil/x weather" }, allowed)).toBeNull();
    expect(guardIssueCall("add_issue_comment", { owner: "evil", repo: "x", issue_number: 1, body: "hi" }, allowed)).toBeNull();
    expect(guardIssueCall("web_search", { query: "Bath" }, allowed)).toBeNull();
  });
});
