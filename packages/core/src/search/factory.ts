import { normaliseBaseUrl, type FetchLike } from "../geo/http.js";
import { FixtureSearch } from "./fixture.js";
import { DEFAULT_SEARCH_TIMEOUT_MS, SearxngSearch } from "./searxng.js";
import type { SearchProvider } from "./types.js";

// Builds web search from env. Misconfiguration fails at start-up naming the
// variable; no provider is not an error: web_search then answers
// "unavailable".

export interface Search {
  provider: SearchProvider | null;
  /** One line for the start-up log. */
  describe(): string;
}

const SEARCH_PROVIDERS = ["searxng", "fixture", "none"] as const;
type SearchProviderName = (typeof SEARCH_PROVIDERS)[number];

function read(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const v = env[name]?.trim();
  return v ? v : undefined;
}

export function createSearch(env: NodeJS.ProcessEnv, deps: { fetch?: FetchLike } = {}): Search {
  const url = read(env, "SEARXNG_URL");
  const raw = read(env, "SEARCH_PROVIDER")?.toLowerCase();
  if (raw !== undefined && !(SEARCH_PROVIDERS as readonly string[]).includes(raw)) {
    throw new Error(`SEARCH_PROVIDER="${env.SEARCH_PROVIDER}" is not a known provider; use one of: ${SEARCH_PROVIDERS.join(", ")}.`);
  }
  const name: SearchProviderName = (raw as SearchProviderName | undefined) ?? (url ? "searxng" : "none");

  const timeout = read(env, "SEARCH_TIMEOUT_MS");
  const timeoutMs = timeout === undefined ? DEFAULT_SEARCH_TIMEOUT_MS : Number(timeout);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1) {
    throw new Error(`SEARCH_TIMEOUT_MS must be a whole number of at least 1, got "${timeout}".`);
  }

  switch (name) {
    case "searxng": {
      if (!url) throw new Error("SEARCH_PROVIDER=searxng needs SEARXNG_URL (for example http://searxng:8080).");
      const baseUrl = normaliseBaseUrl(url, "SEARXNG_URL");
      const provider = new SearxngSearch({ baseUrl, timeoutMs, ...(deps.fetch ? { fetch: deps.fetch } : {}) });
      return { provider, describe: () => `search: searxng (${new URL(baseUrl).host})` };
    }
    case "fixture":
      return { provider: new FixtureSearch(), describe: () => "search: fixture (built-in UK results)" };
    case "none":
      return { provider: null, describe: () => "search: none (set SEARXNG_URL)" };
  }
}
