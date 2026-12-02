// Chat streams for tests, in the server's format.

/** One SSE event as the server writes it. */
export const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/**
 * A text/event-stream response that delivers `chunks` one by one. `end`
 * says what happens after the last chunk: the server closes (default), the
 * connection breaks, or the stream stays open until the request is aborted.
 */
export function sseResponse(chunks: string[], end: "close" | "break" | "hang" = "close"): Response {
  const encoder = new TextEncoder();
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      await new Promise((r) => setTimeout(r, 0));
      if (i < chunks.length) {
        controller.enqueue(encoder.encode(chunks[i++]!));
        return;
      }
      if (end === "close") controller.close();
      else if (end === "break") controller.error(new TypeError("network error"));
      else await new Promise(() => {}); // hangs until cancelled
    },
  });
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

/** Cuts text into pieces of every size from 1 up, cycling, so events split anywhere. */
export function splitAnywhere(text: string): string[] {
  const out: string[] = [];
  let at = 0;
  let size = 1;
  while (at < text.length) {
    out.push(text.slice(at, at + size));
    at += size;
    size = (size % 7) + 1;
  }
  return out;
}
