// Feature requests filed as GitHub issues through a tool server (decision 54).
// The app has no GitHub code of its own: the owner's MCP gateway offers the
// GitHub MCP server's issue tools, whose exact names are not known in
// advance (a gateway may put a prefix in front). These rules recognise them
// by name, and keep an issue-creating call to the one repository set in
// FEATURE_REQUESTS_REPO. The real limit is the token's scope on the gateway;
// this is a second line, so a confused or misled model cannot file
// somewhere else through this app.
import type { ToolOutcome } from "../tools/types.js";

/** A GitHub repository, as `owner/name`. */
export interface IssueRepo {
  owner: string;
  repo: string;
}

// GitHub's own limits: an owner is letters, digits and single dashes (at most
// 39); a repository name is letters, digits, dots, dashes and underscores.
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;

/** `owner/name` as a repository, or null when it is not one GitHub would accept. */
export function parseRepo(text: string): IssueRepo | null {
  const parts = text.trim().split("/");
  if (parts.length !== 2) return null;
  const [owner, repo] = parts as [string, string];
  if (!OWNER.test(owner) || !REPO.test(repo) || repo === "." || repo === "..") return null;
  return { owner, repo };
}

export const repoName = (r: IssueRepo) => `${r.owner}/${r.repo}`;

/**
 * The name, lower case, with an optional gateway prefix in front of the
 * part that matters. A part only counts at the start of the name or after
 * `_`, `-` or `.`, so `github_create_issue` counts and `recreate_issue` does
 * not.
 */
const endsWithPart = (name: string, part: string) => new RegExp(`(?:^|[_.-])${part}$`).test(name.toLowerCase());

/**
 * Whether a tool creates issues: a name ending in `create_issue` (the GitHub
 * MCP server's older tool) or `issue_write` (its newer one, which creates
 * and updates), after an optional prefix. `sub_issue_write` adds sub-issues
 * and is left out.
 */
export function isIssueCreateTool(name: string): boolean {
  if (endsWithPart(name, "sub_issue_write")) return false;
  return endsWithPart(name, "create_issue") || endsWithPart(name, "issue_write");
}

/** Whether a tool searches or lists issues: a name ending in `search_issues` or `list_issues`, after an optional prefix. */
export function isIssueSearchTool(name: string): boolean {
  return endsWithPart(name, "search_issues") || endsWithPart(name, "list_issues");
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The repository a call's arguments name: `owner` with `repo`, or one
 * `repository` (or `repo`) as `owner/name`. Null when the arguments name
 * none, or name it in a way that cannot be read for sure (two that differ,
 * something that is not text).
 */
export function targetRepo(args: unknown): IssueRepo | null {
  if (!isPlainObject(args)) return null;
  const { owner, repo, repository } = args;
  const named: IssueRepo[] = [];
  if (typeof repo === "string" && repo.includes("/")) {
    const full = parseRepo(repo);
    if (!full) return null;
    named.push(full);
    // An owner next to a full name must agree with it.
    if (owner !== undefined) {
      if (typeof owner !== "string") return null;
      named.push({ owner, repo: full.repo });
    }
  } else if (owner !== undefined || repo !== undefined) {
    if (typeof owner !== "string" || typeof repo !== "string") return null;
    named.push({ owner: owner.trim(), repo: repo.trim() });
  }
  if (repository !== undefined) {
    if (typeof repository !== "string") return null;
    const full = parseRepo(repository);
    if (!full) return null;
    named.push(full);
  }
  if (named.length === 0) return null;
  const first = named[0]!;
  return named.every((r) => sameRepo(r, first)) ? first : null;
}

/** GitHub names are not case-sensitive. */
export const sameRepo = (a: IssueRepo, b: IssueRepo) =>
  a.owner.toLowerCase() === b.owner.toLowerCase() && a.repo.toLowerCase() === b.repo.toLowerCase();

/**
 * Checked before a tool server's tool is called, when FEATURE_REQUESTS_REPO
 * is set: an issue-creating call goes through only when it names exactly
 * that repository, and (for a tool that also updates, like `issue_write`)
 * only to create. Anything else is refused before it is sent. Other tools
 * are not looked at: this guards the one thing the app asks the model to
 * do on GitHub, not every GitHub tool.
 */
export function guardIssueCall(name: string, args: unknown, allowed: IssueRepo): Extract<ToolOutcome, { ok: false }> | null {
  if (!isIssueCreateTool(name)) return null;
  const refuse = (message: string): Extract<ToolOutcome, { ok: false }> => ({ ok: false, error: { code: "invalid_input", message } });
  const target = targetRepo(args);
  if (!target) {
    return refuse(`Not sent: ${name} must name one repository, as owner "${allowed.owner}" and repo "${allowed.repo}".`);
  }
  if (!sameRepo(target, allowed)) {
    return refuse(`Not sent: feature requests can only be filed in ${repoName(allowed)}, not in another repository.`);
  }
  const method = isPlainObject(args) ? args.method : undefined;
  if (method !== undefined && method !== "create") {
    return refuse(`Not sent: the assistant may only create issues (method "create"), never change them.`);
  }
  return null;
}
