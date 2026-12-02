import { vi } from "vitest";

export interface SentRequest {
  method: string;
  /** Path and query, e.g. "/api/trips?x=1". */
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

/** A JSON response. */
export const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/**
 * Replaces the global fetch for one test: `answer` gets each request (what
 * the app sent, headers lower-cased, JSON body parsed) and returns the
 * response. Every request is kept in `sent`.
 */
export function fakeFetch(answer: (req: SentRequest) => Response | Promise<Response>) {
  const sent: SentRequest[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries((init.headers ?? {}) as Record<string, string>)) headers[k.toLowerCase()] = v;
    const req: SentRequest = {
      method: init.method ?? "GET",
      url: String(input),
      headers,
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
    };
    sent.push(req);
    return answer(req);
  });
  vi.stubGlobal("fetch", fn);
  return { sent, fn };
}
