// Web search. Most callers only need createSearch.
export { createSearch, type Search } from "./factory.js";
export { SearxngSearch, DEFAULT_SEARCH_TIMEOUT_MS, type SearxngOptions } from "./searxng.js";
export { FixtureSearch, UK_SEARCH_FIXTURE, type SearchFixture } from "./fixture.js";
export {
  DEFAULT_SEARCH_LIMIT,
  MAX_SEARCH_LIMIT,
  SearchUnavailableError,
  type SearchProvider,
  type SearchResult,
} from "./types.js";
