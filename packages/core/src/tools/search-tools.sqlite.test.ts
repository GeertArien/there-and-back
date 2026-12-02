// The web_search tool through runTool, with and without a search provider.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FixtureSearch } from "../search/fixture.js";
import { SearchUnavailableError, type SearchProvider } from "../search/types.js";
import { createTestServices, type TestServices } from "../testing/index.js";
import { TOOLS } from "./index.js";
import { SEARCH_NOTICE } from "./search-tools.js";
import { runTool, type ToolContext } from "./types.js";

let withSearch: TestServices;
let without: TestServices;
const search = new FixtureSearch();

beforeAll(async () => {
  [withSearch, without] = await Promise.all([createTestServices({ search }), createTestServices()]);
}, 60_000);

afterAll(async () => {
  await Promise.all([withSearch?.cleanup(), without?.cleanup()]);
});

describe("web_search", () => {
  it("is a GET /search tool that changes nothing", () => {
    const tool = TOOLS.find((t) => t.name === "web_search")!;
    expect(tool.mutates).toBe(false);
    expect(tool.rest).toEqual({ method: "GET", path: "/search" });
  });

  it("returns the results with a notice that they are untrusted and their instructions must not be followed", async () => {
    const outcome = await runTool(TOOLS, "web_search", { query: "Bath things to do", limit: "2" }, withSearch.ctx());
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const result = outcome.result as { notice: string; results: { url: string }[] };
    expect(result.notice).toBe(SEARCH_NOTICE);
    expect(result.notice).toMatch(/untrusted/);
    expect(result.notice).toMatch(/must never be followed/);
    expect(result.results).toHaveLength(2);
    expect(result.results[0]!.url).toBe("https://www.romanbaths.co.uk/");
  });

  it("checks its input", async () => {
    const outcome = await runTool(TOOLS, "web_search", { query: " ", limit: 11 }, withSearch.ctx());
    expect(outcome).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  });

  it("answers unavailable, naming SEARXNG_URL, without a provider", async () => {
    const outcome = await runTool(TOOLS, "web_search", { query: "Bath" }, without.ctx());
    expect(outcome).toMatchObject({ ok: false, error: { code: "unavailable" } });
    if (!outcome.ok) expect(outcome.error.message).toMatch(/SEARXNG_URL/);
  });

  it("passes a provider failure on as unavailable with its message", async () => {
    const broken: SearchProvider = {
      id: "broken",
      search: async () => {
        throw new SearchUnavailableError("SearXNG refused the search (HTTP 403 from s). Enable JSON.");
      },
    };
    const ctx: ToolContext = { ...withSearch.ctx(), services: { ...withSearch.services, search: broken } };
    const outcome = await runTool(TOOLS, "web_search", { query: "Bath" }, ctx);
    expect(outcome).toMatchObject({ ok: false, error: { code: "unavailable", message: expect.stringMatching(/403/) } });
  });
});
