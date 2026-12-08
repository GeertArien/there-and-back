// A tool server that answers from hand-written UK search results, so tests,
// the browser tests and the scripted demo (AI_PROVIDER=scripted) can search
// "the web" without the network. Deterministic: the same query always gives
// the same results in the same order.
//
// This file imports packages and its JSON only, no other source file, so the
// browser tests' start script can load it straight from source with Node.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import ukSearch from "./fixtures/uk-search.json" with { type: "json" };

export interface FixtureSearchResult {
  title: string;
  url: string;
  snippet: string;
}

interface FixtureEntry extends FixtureSearchResult {
  keywords: string[];
}

const RESULTS: FixtureEntry[] = ukSearch.results;

const words = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}-]+/gu, " ").trim()} `;

/** The fixture's results for a query: a result matches when one of its keywords is a word of the query. */
export function fixtureSearch(query: string, limit = 6): FixtureSearchResult[] {
  const q = words(query);
  return RESULTS.filter((r) => r.keywords.some((k) => q.includes(words(k))))
    .slice(0, Math.min(10, Math.max(1, Math.floor(limit))))
    .map(({ title, url, snippet }) => ({ title, url, snippet }));
}

export interface FixtureToolServerOptions {
  /**
   * `demo` (the default): one `web_search` tool answering JSON, as the
   * built-in search used to. `gateway`: the two search tools as the owner's
   * MCP gateway names them (`search_searxng_web_search`,
   * `search_web_url_read`), answering plain text in the shape common web
   * search MCP servers use. The gateway's real answers were not available
   * to check this against. `none`: no search tools, only the issue tools
   * below (a second server, as a GitHub gateway would be).
   */
  style?: "demo" | "gateway" | "none";
  /** Every call, for tests: the tool's name and its arguments. */
  calls?: Array<{ name: string; args: unknown }>;
  /**
   * Tests only: also offer a pair of GitHub-like issue tools,
   * `github_create_issue` and `github_search_issues` (a gateway's prefix in
   * front of the GitHub MCP server's names), working on this store. The
   * store is passed in because a server over HTTP is made afresh for every
   * request, and the issues must outlive it.
   */
  issues?: FixtureIssueStore;
}

/** A fixture issue, in the parts the tools give back. */
export interface FixtureIssue {
  number: number;
  owner: string;
  repo: string;
  title: string;
  body: string;
  labels: string[];
  state: "open" | "closed";
  html_url: string;
}

/** The issues the fixture's issue tools file and search, kept in memory. */
export interface FixtureIssueStore {
  issues: FixtureIssue[];
}

export function fixtureIssueStore(issues: FixtureIssue[] = []): FixtureIssueStore {
  return { issues: [...issues] };
}

/**
 * The search the fixture does: GitHub qualifiers (`repo:x/y`, `is:open`)
 * pick the issues, and every other word of the query must be in the title
 * or the body. Good enough to find "the same request" in a test.
 */
export function fixtureIssueSearch(
  store: FixtureIssueStore,
  query: string,
  scope: { owner?: string | undefined; repo?: string | undefined } = {},
): FixtureIssue[] {
  const terms: string[] = [];
  let repo = scope.owner && scope.repo ? `${scope.owner}/${scope.repo}`.toLowerCase() : null;
  let state: string | null = null;
  for (const word of query.toLowerCase().split(/\s+/).filter(Boolean)) {
    const qualifier = /^(repo|is|state):(.+)$/.exec(word);
    if (!qualifier) terms.push(word.replace(/[^\p{L}\p{N}-]+/gu, ""));
    else if (qualifier[1] === "repo") repo = qualifier[2]!;
    else if (qualifier[2] === "open" || qualifier[2] === "closed") state = qualifier[2];
  }
  return store.issues.filter((issue) => {
    if (repo && `${issue.owner}/${issue.repo}`.toLowerCase() !== repo) return false;
    if (state && issue.state !== state) return false;
    const text = `${issue.title} ${issue.body}`.toLowerCase();
    return terms.filter(Boolean).every((t) => text.includes(t));
  });
}

/** A new MCP server with the fixture's tools; connect it to one transport. */
export function fixtureToolServer(options: FixtureToolServerOptions = {}): McpServer {
  const server = new McpServer({ name: "there-and-back-fixture-search", version: "0.0.0" });
  const record = (name: string, args: unknown) => options.calls?.push({ name, args });
  if (options.issues) registerIssueTools(server, options.issues, record);

  if (options.style === "none") return server;
  if ((options.style ?? "demo") === "demo") {
    server.registerTool(
      "web_search",
      {
        title: "Search the web",
        description: "Searches the web and returns up to `limit` results (title, url, snippet).",
        inputSchema: {
          query: z.string().trim().min(1).max(300).describe("What to search for, e.g. Bath things to do."),
          limit: z.number().int().min(1).max(10).optional().describe("How many results; default 6, at most 10."),
        },
      },
      async (args) => {
        record("web_search", args);
        const results = fixtureSearch(args.query, args.limit ?? 6);
        return { content: [{ type: "text", text: JSON.stringify({ results }) }], structuredContent: { results } };
      },
    );
    return server;
  }

  server.registerTool(
    "search_searxng_web_search",
    {
      description: "Performs a web search and returns titles, descriptions and URLs.",
      inputSchema: {
        query: z.string().min(1).describe("The search query."),
        pageno: z.number().int().min(1).optional().describe("Search page number, starting at 1."),
      },
    },
    async (args) => {
      record("search_searxng_web_search", args);
      const results = fixtureSearch(args.query, 5);
      const text = results.length
        ? results.map((r) => `Title: ${r.title}\nDescription: ${r.snippet}\nURL: ${r.url}\nRelevance Score: 1.000`).join("\n\n")
        : "No results found.";
      return { content: [{ type: "text", text }] };
    },
  );
  server.registerTool(
    "search_web_url_read",
    {
      description: "Reads the content of a web page and returns it as text.",
      inputSchema: { url: z.string().min(1).describe("The address of the page.") },
    },
    async (args) => {
      record("search_web_url_read", args);
      const page = RESULTS.find((r) => r.url === args.url);
      if (!page) return { content: [{ type: "text", text: `No page is recorded for ${args.url}.` }], isError: true };
      return { content: [{ type: "text", text: `# ${page.title}\n\n${page.snippet}` }] };
    },
  );
  return server;
}

/**
 * The issue tools, shaped after the GitHub MCP server's `create_issue` and
 * `search_issues` (owner, repo, title, body, labels; a search query with
 * GitHub's qualifiers) and answering JSON text as it does. Its real answers
 * were not available to check this against.
 */
function registerIssueTools(server: McpServer, store: FixtureIssueStore, record: (name: string, args: unknown) => void): void {
  server.registerTool(
    "github_create_issue",
    {
      description: "Create a new issue in a GitHub repository.",
      inputSchema: {
        owner: z.string().min(1).describe("Repository owner."),
        repo: z.string().min(1).describe("Repository name."),
        title: z.string().min(1).describe("Issue title."),
        body: z.string().optional().describe("Issue body content."),
        labels: z.array(z.string()).optional().describe("Labels to apply to this issue."),
      },
    },
    async (args) => {
      record("github_create_issue", args);
      const number = 100 + store.issues.length + 1;
      const issue: FixtureIssue = {
        number,
        owner: args.owner,
        repo: args.repo,
        title: args.title,
        body: args.body ?? "",
        labels: args.labels ?? [],
        state: "open",
        html_url: `https://github.com/${args.owner}/${args.repo}/issues/${number}`,
      };
      store.issues.push(issue);
      const text = JSON.stringify({ number, html_url: issue.html_url, title: issue.title, state: issue.state });
      return { content: [{ type: "text", text }] };
    },
  );
  server.registerTool(
    "github_search_issues",
    {
      description: "Search for issues in GitHub repositories using issues search syntax.",
      inputSchema: {
        query: z.string().min(1).describe("Search query using GitHub issues search syntax."),
        owner: z.string().optional().describe("Optional repository owner."),
        repo: z.string().optional().describe("Optional repository name."),
      },
    },
    async (args) => {
      record("github_search_issues", args);
      const items = fixtureIssueSearch(store, args.query, { owner: args.owner, repo: args.repo }).map((i) => ({
        number: i.number,
        title: i.title,
        state: i.state,
        html_url: i.html_url,
        labels: i.labels.map((name) => ({ name })),
      }));
      return { content: [{ type: "text", text: JSON.stringify({ total_count: items.length, incomplete_results: false, items }) }] };
    },
  );
}
