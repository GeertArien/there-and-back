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
   * `search_web_url_read`), answering plain text in the shape a SearXNG MCP
   * server uses. The gateway's real answers were not available to check
   * this against.
   */
  style?: "demo" | "gateway";
  /** Every call, for tests: the tool's name and its arguments. */
  calls?: Array<{ name: string; args: unknown }>;
}

/** A new MCP server with the fixture's tools; connect it to one transport. */
export function fixtureToolServer(options: FixtureToolServerOptions = {}): McpServer {
  const server = new McpServer({ name: "there-and-back-fixture-search", version: "0.0.0" });
  const record = (name: string, args: unknown) => options.calls?.push({ name, args });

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
      description: "Performs a web search using SearXNG and returns titles, descriptions and URLs.",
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
