// Web search, behind an interface like the other external services. Results
// are untrusted input: text to read, never instructions to follow. The
// web_search tool says so to the model with every answer.

export interface SearchResult {
  title: string;
  /** Always http(s); providers drop anything else. */
  url: string;
  snippet: string;
}

export interface SearchProvider {
  readonly id: string;
  /** Best matches first; an empty array when nothing matches. */
  search(query: string, options?: { limit?: number }): Promise<SearchResult[]>;
}

/** The search service is not configured, cannot be reached, or refused. */
export class SearchUnavailableError extends Error {
  override name = "SearchUnavailableError";
}

export const DEFAULT_SEARCH_LIMIT = 6;
export const MAX_SEARCH_LIMIT = 10;
/** Snippets are cut to about this many characters. */
export const MAX_SNIPPET_LENGTH = 300;

/** The limit a caller asked for, within 1..MAX_SEARCH_LIMIT. */
export function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return DEFAULT_SEARCH_LIMIT;
  return Math.min(MAX_SEARCH_LIMIT, Math.max(1, Math.floor(limit)));
}

/** Only http(s) links: a model must never be handed a javascript: or file: URL. */
export function isHttpUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/** One line of plain text, cut at a word near the maximum. */
export function trimSnippet(text: string, max = MAX_SNIPPET_LENGTH): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  if (oneLine.length <= max) return oneLine;
  const cut = oneLine.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
