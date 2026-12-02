import type { FetchLike } from "../geo/http.js";
import {
  SearchUnavailableError,
  clampLimit,
  isHttpUrl,
  trimSnippet,
  type SearchProvider,
  type SearchResult,
} from "./types.js";

// Web search through a SearXNG instance (self-hosted, no key): one GET to
// `{base}/search?q=…&format=json`. Errors name the host only, never the URL
// with its query string.

export const DEFAULT_SEARCH_TIMEOUT_MS = 10_000;

export interface SearxngOptions {
  baseUrl: string;
  /** Defaults to the global fetch; tests pass a fake. */
  fetch?: FetchLike;
  timeoutMs?: number;
}

interface SearxngAnswer {
  results?: Array<{ title?: unknown; url?: unknown; content?: unknown }>;
}

export class SearxngSearch implements SearchProvider {
  readonly id = "searxng";
  readonly baseUrl: string;
  private readonly fetch: FetchLike;
  private readonly timeoutMs: number;

  constructor(options: SearxngOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.fetch = options.fetch ?? ((url, init) => fetch(url, init));
    this.timeoutMs = options.timeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS;
  }

  async search(query: string, options: { limit?: number } = {}): Promise<SearchResult[]> {
    const limit = clampLimit(options.limit);
    const url = `${this.baseUrl}/search?${new URLSearchParams({ q: query, format: "json" })}`;
    const host = new URL(this.baseUrl).host;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let status: number;
    let text: string;
    try {
      const res = await this.fetch(url, { headers: { Accept: "application/json" }, signal: controller.signal });
      status = res.status;
      text = await res.text();
    } catch (err) {
      if (controller.signal.aborted) {
        throw new SearchUnavailableError(`SearXNG did not answer within ${Math.round(this.timeoutMs / 1000)} s (${host}).`);
      }
      const reason = err instanceof Error ? (err.cause instanceof Error ? err.cause.message : err.message) : String(err);
      throw new SearchUnavailableError(`SearXNG could not be reached at ${host}: ${reason}`, { cause: err });
    } finally {
      clearTimeout(timer);
    }

    if (status === 403) {
      // SearXNG answers 403 to format=json unless the instance allows it.
      throw new SearchUnavailableError(
        `SearXNG refused the search (HTTP 403 from ${host}). This usually means the JSON format is not enabled: ` +
          `add "json" to search.formats in the instance's settings.yml.`,
      );
    }
    if (status === 429) {
      throw new SearchUnavailableError(`SearXNG is rate limiting searches (HTTP 429 from ${host}). Try again later.`);
    }
    if (status < 200 || status >= 300) {
      throw new SearchUnavailableError(`SearXNG answered HTTP ${status} (${host}).`);
    }

    let answer: SearxngAnswer;
    try {
      answer = JSON.parse(text) as SearxngAnswer;
    } catch {
      throw new SearchUnavailableError(`SearXNG sent an answer that is not JSON (${host}).`);
    }

    const out: SearchResult[] = [];
    const seen = new Set<string>();
    for (const r of answer.results ?? []) {
      if (!isHttpUrl(r.url) || seen.has(r.url)) continue;
      seen.add(r.url);
      out.push({
        title: trimSnippet(typeof r.title === "string" ? r.title : r.url, 200),
        url: r.url,
        snippet: trimSnippet(typeof r.content === "string" ? r.content : ""),
      });
      if (out.length >= limit) break;
    }
    return out;
  }
}
