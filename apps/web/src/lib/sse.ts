// A small Server-Sent Events parser. The stream is read with fetch (the
// bearer header rules out EventSource), so the text arrives in arbitrary
// chunks; this turns the buffered text into whole messages and hands back
// what is left for the next chunk. Follows the parts of the SSE format the
// server uses: `event:`, `data:` (several lines joined by "\n"), `id:`,
// comment lines starting with ":", and any of \n, \r\n or \r as line ends.

export interface SseMessage {
  /** "message" when the server named none. */
  event: string;
  data: string;
  id?: string;
}

export function parseSse(buffer: string): { messages: SseMessage[]; rest: string } {
  // A lone \r at the very end may be the first half of \r\n: keep it back.
  let hold = "";
  let text = buffer;
  if (text.endsWith("\r")) {
    hold = "\r";
    text = text.slice(0, -1);
  }
  text = text.replace(/\r\n?/g, "\n");

  const end = text.lastIndexOf("\n\n");
  if (end < 0) return { messages: [], rest: text + hold };

  const messages: SseMessage[] = [];
  for (const block of text.slice(0, end).split("\n\n")) {
    let event = "";
    let id: string | undefined;
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (line === "" || line.startsWith(":")) continue; // comments, e.g. ": ping"
      const colon = line.indexOf(":");
      const field = colon < 0 ? line : line.slice(0, colon);
      let value = colon < 0 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "event") event = value;
      else if (field === "data") data.push(value);
      else if (field === "id") id = value;
      // "retry" and unknown fields are ignored.
    }
    // A block with no data (only comments, say) dispatches nothing.
    if (data.length === 0) continue;
    messages.push({ event: event || "message", data: data.join("\n"), ...(id !== undefined ? { id } : {}) });
  }
  return { messages, rest: text.slice(end + 2) + hold };
}

/**
 * Reads a whole SSE body and hands on each message as it completes. Resolves
 * when the body ends (an unfinished last message is dropped); rejects when a
 * read fails, e.g. the connection dropped. For streams that end on their own,
 * such as the assistant's answer; the live stream keeps its own loop because
 * it also watches for silence. Aborting `signal` cancels the body, so a
 * pending read ends whatever the fetch implementation does with the abort.
 */
export async function readSse(
  body: ReadableStream<Uint8Array>,
  onMessage: (message: SseMessage) => void,
  signal?: AbortSignal,
): Promise<void> {
  const reader = body.getReader();
  const hangUp = () => void reader.cancel().catch(() => {});
  if (signal?.aborted) hangUp();
  signal?.addEventListener("abort", hangUp, { once: true });
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      const parsed = parseSse(buffer + decoder.decode(value, { stream: true }));
      buffer = parsed.rest;
      for (const message of parsed.messages) onMessage(message);
    }
  } finally {
    signal?.removeEventListener("abort", hangUp);
    reader.releaseLock();
  }
}
