import { GeoUnavailableError } from "./types.js";

// The one place geo providers talk HTTP. Everything goes through an injected
// `fetch` (tests pass a fake one, so they never touch the network), with a
// timeout per attempt, a bounded wait-and-retry on 429, and failures turned
// into GeoUnavailableError with a message a person can act on. Messages name
// the host only, never a URL with a query string or a header, so API keys
// cannot leak into logs.

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface HttpOptions {
  /** Defaults to the global fetch. */
  fetch?: FetchLike;
  /** Per attempt, including reading the body. Default 15 s. */
  timeoutMs?: number;
  /** How many times a 429 is retried before giving up. Default 5. */
  maxRetries?: number;
  /** A 429 asking us to wait longer than this fails at once. Default 65 s. */
  maxRetryWaitMs?: number;
  /** Injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface HttpAnswer {
  status: number;
  headers: Headers;
  text: string;
}

export interface GeoRequest {
  url: string;
  init?: RequestInit;
  /** Human name of the service, e.g. "openrouteservice". */
  service: string;
  /** Appended to 401/403 messages, e.g. "Check ORS_API_KEY." */
  authHint?: string;
  /** Spaces out requests to respect a provider's rate policy. */
  limiter?: RateLimiter;
}

export const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RETRIES = 5;
const DEFAULT_MAX_RETRY_WAIT_MS = 65_000;

export const realSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "an invalid URL";
  }
}

/** Retry-After is either seconds or an HTTP date. Returns ms, or null. */
export function parseRetryAfter(value: string | null, now: number): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.ceil(Number(trimmed) * 1000);
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return null;
  return Math.max(0, date - now);
}

/**
 * Makes sure starts are at least `minIntervalMs` apart, across every caller
 * sharing the limiter. Reservations are taken synchronously, so concurrent
 * callers queue up in call order.
 */
export class RateLimiter {
  private nextStart = 0;
  constructor(
    private readonly minIntervalMs: number,
    private readonly clock: { now?: () => number; sleep?: (ms: number) => Promise<void> } = {},
  ) {}

  async acquire(): Promise<void> {
    const now = (this.clock.now ?? Date.now)();
    const startAt = Math.max(now, this.nextStart);
    this.nextStart = startAt + this.minIntervalMs;
    if (startAt > now) await (this.clock.sleep ?? realSleep)(startAt - now);
  }
}

export async function geoRequest(req: GeoRequest, opts: HttpOptions = {}): Promise<HttpAnswer> {
  const doFetch = opts.fetch ?? ((url: string, init?: RequestInit) => fetch(url, init));
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRetries = opts.maxRetries ?? DEFAULT_MAX_RETRIES;
  const maxWait = opts.maxRetryWaitMs ?? DEFAULT_MAX_RETRY_WAIT_MS;
  const sleep = opts.sleep ?? realSleep;
  const now = opts.now ?? Date.now;
  const host = hostOf(req.url);

  for (let attempt = 0; ; attempt++) {
    await req.limiter?.acquire();
    const answer = await attemptOnce(doFetch, req, timeoutMs, host);

    if (answer.status === 429) {
      const asked = parseRetryAfter(answer.headers.get("retry-after"), now());
      // Without a Retry-After, back off 2, 4, 8, 16, 32 s: together that
      // spans a per-minute quota window.
      const wait = asked ?? 2000 * 2 ** attempt;
      if (attempt >= maxRetries || wait > maxWait) {
        throw new GeoUnavailableError(
          `${req.service} is rate limiting requests (HTTP 429 from ${host})` +
            (asked !== null ? `; it asks to retry after ${Math.ceil(asked / 1000)} s` : "") +
            `. Try again later.`,
        );
      }
      await sleep(wait);
      continue;
    }
    if (answer.status === 401 || answer.status === 403) {
      throw new GeoUnavailableError(
        `${req.service} refused the request (HTTP ${answer.status} from ${host})` +
          detail(answer.text) +
          (req.authHint ? ` ${req.authHint}` : ""),
      );
    }
    if (answer.status >= 500) {
      throw new GeoUnavailableError(
        `${req.service} is not working right now (HTTP ${answer.status} from ${host})${detail(answer.text)}`,
      );
    }
    return answer;
  }
}

async function attemptOnce(
  doFetch: FetchLike,
  req: GeoRequest,
  timeoutMs: number,
  host: string,
): Promise<HttpAnswer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await doFetch(req.url, { ...req.init, signal: controller.signal });
    const text = await res.text();
    return { status: res.status, headers: res.headers, text };
  } catch (err) {
    if (controller.signal.aborted) {
      throw new GeoUnavailableError(
        `${req.service} did not answer within ${Math.round(timeoutMs / 1000)} s (${host}).`,
      );
    }
    const reason = err instanceof Error ? (err.cause instanceof Error ? err.cause.message : err.message) : String(err);
    throw new GeoUnavailableError(`${req.service} could not be reached at ${host}: ${reason}`, {
      cause: err,
    });
  } finally {
    clearTimeout(timer);
  }
}

/** A short, single-line excerpt of an error body for messages. */
export function detail(text: string): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  if (!oneLine) return ".";
  return `: ${oneLine.length > 200 ? `${oneLine.slice(0, 200)}…` : oneLine}`;
}

/** Checks a configured base URL and drops trailing slashes. */
export function normaliseBaseUrl(value: string, envName: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${envName} is not a valid URL: "${value}".`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`${envName} must be an http(s) URL, got "${url.protocol}".`);
  }
  return value.replace(/\/+$/, "");
}

export function parseJson(text: string, service: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new GeoUnavailableError(`${service} sent an answer that is not JSON${detail(text)}`);
  }
}
