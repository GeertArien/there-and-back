import ukFixture from "./fixtures/uk.json" with { type: "json" };
import { clampLimit, isHttpUrl, trimSnippet, type SearchProvider, type SearchResult } from "./types.js";

// Recorded-style search results for tests, CI and demos, so none of them
// needs the network. Deterministic: the same query always gives the same
// results in the same order.

export interface SearchFixture {
  description?: string;
  results: Array<SearchResult & { keywords: string[] }>;
}

/** The shipped fixture: a handful of real UK sights, keyed by place. */
export const UK_SEARCH_FIXTURE: SearchFixture = ukFixture;

const words = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}-]+/gu, " ").trim()} `;

export class FixtureSearch implements SearchProvider {
  readonly id = "fixture";
  /** Every query, for tests. */
  readonly queries: string[] = [];

  constructor(private readonly fixture: SearchFixture = UK_SEARCH_FIXTURE) {}

  async search(query: string, options: { limit?: number } = {}): Promise<SearchResult[]> {
    this.queries.push(query);
    const q = words(query);
    return this.fixture.results
      .filter((r) => r.keywords.some((k) => q.includes(words(k))))
      .filter((r) => isHttpUrl(r.url))
      .slice(0, clampLimit(options.limit))
      .map((r) => ({ title: r.title, url: r.url, snippet: trimSnippet(r.snippet) }));
  }
}
