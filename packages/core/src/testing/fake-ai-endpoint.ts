import type { FetchFn } from "../ai/settings.js";

/** One request the fake endpoint received. */
export interface FakeAiCall {
  url: string;
  method: string;
  authorization: string | null;
  body: unknown;
}

export interface FakeAiEndpointOptions {
  /** When set, requests without `Authorization: Bearer <key>` get 401. */
  key?: string;
  /** What GET /models lists. */
  models?: string[];
  /** The answer's text. */
  reply?: string;
  /** A fixed status for every request (an outage, a 404 for an unknown model). */
  status?: number;
  /** Error text in the failed answer; providers sometimes quote the key back. */
  errorBody?: string;
}

/**
 * A fetch that plays an OpenAI-compatible endpoint (GET /models and a
 * streamed POST /chat/completions), for tests of Settings → AI and the chat
 * without the network. Every call is kept in `calls`.
 */
export function fakeAiEndpoint(options: FakeAiEndpointOptions = {}): { fetch: FetchFn; calls: FakeAiCall[] } {
  const calls: FakeAiCall[] = [];
  const fetchFn: FetchFn = async (url, init = {}) => {
    const headers = new Headers(init.headers);
    calls.push({
      url,
      method: init.method ?? "GET",
      authorization: headers.get("authorization"),
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
    });
    if (options.status) {
      return new Response(options.errorBody ?? JSON.stringify({ error: { message: "failed" } }), { status: options.status });
    }
    if (options.key && headers.get("authorization") !== `Bearer ${options.key}`) {
      return new Response(options.errorBody ?? JSON.stringify({ error: { message: "Incorrect API key provided." } }), { status: 401 });
    }
    if (url.endsWith("/models")) {
      return Response.json({ object: "list", data: (options.models ?? ["model-a", "model-b"]).map((id) => ({ id, object: "model" })) });
    }
    if (url.endsWith("/chat/completions")) {
      const text = options.reply ?? "OK";
      const chunks = [
        { choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      ];
      const body = `${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("")}data: [DONE]\n\n`;
      return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }
    return new Response("not found", { status: 404 });
  };
  return { fetch: fetchFn, calls };
}
