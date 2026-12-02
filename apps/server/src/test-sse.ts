import type { FastifyInstance } from "fastify";
import type { AddressInfo } from "node:net";

// Server-sent events never end on their own, so the stream tests run against
// a really listening app and read the stream with fetch.

export interface SseEvent {
  event: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: any;
}

/** Starts the app on an ephemeral port on localhost; returns its base URL. */
export async function listen(app: FastifyInstance): Promise<string> {
  await app.listen({ port: 0, host: "127.0.0.1" });
  const { port } = app.server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

/**
 * Closes a test app without waiting for idle sockets: after an aborted
 * stream, fetch (undici) opens a spare connection that it keeps for 4 s, and
 * Node does not count a connection without a request as idle.
 */
export async function closeApp(app: FastifyInstance): Promise<void> {
  const closing = app.close();
  app.server.closeAllConnections();
  await closing;
}

/** A small SSE reader: events in order, `: comments` apart, and the end. */
export class SseClient {
  readonly events: SseEvent[] = [];
  readonly comments: string[] = [];
  /** Resolves when the server ends the stream or the client aborts it. */
  readonly ended: Promise<void>;
  private cursor = 0;
  private done = false;
  private wake: (() => void) | null = null;

  private constructor(
    readonly response: Response,
    private readonly abort: AbortController,
  ) {
    this.ended = this.read().finally(() => {
      this.done = true;
      this.wake?.();
    });
  }

  /** Opens a stream. Check `response.status` before reading. */
  static async open(url: string, init: RequestInit = {}): Promise<SseClient> {
    const abort = new AbortController();
    const response = await fetch(url, { ...init, signal: abort.signal });
    return new SseClient(response, abort);
  }

  private async read(): Promise<void> {
    if (!this.response.body || !this.response.headers.get("content-type")?.startsWith("text/event-stream")) return;
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for await (const chunk of this.response.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true });
        let end: number;
        while ((end = buffer.indexOf("\n\n")) >= 0) {
          this.parse(buffer.slice(0, end));
          buffer = buffer.slice(end + 2);
        }
      }
    } catch {
      // Aborted by close(), or the server went away: the stream has ended.
    }
  }

  private parse(block: string): void {
    let event = "message";
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith(":")) this.comments.push(line.slice(1).trim());
      else if (line.startsWith("event: ")) event = line.slice(7);
      else if (line.startsWith("data: ")) data.push(line.slice(6));
    }
    if (data.length === 0) return;
    this.events.push({ event, data: JSON.parse(data.join("\n")) });
    this.wake?.();
  }

  /** The next event not read yet; rejects when the stream ends first or after the timeout. */
  async next(timeoutMs = 2000): Promise<SseEvent> {
    const deadline = Date.now() + timeoutMs;
    while (this.cursor >= this.events.length) {
      if (this.done) throw new Error("The stream ended.");
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`No event within ${timeoutMs} ms.`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left);
        this.wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.wake = null;
    }
    return this.events[this.cursor++]!;
  }

  /** Reads on until an event of this type; returns it. */
  async until(event: string, timeoutMs = 2000): Promise<SseEvent> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const e = await this.next(Math.max(1, deadline - Date.now()));
      if (e.event === event) return e;
    }
  }

  /** Waits for the end of the stream; every event it carried. */
  async all(timeoutMs = 5000): Promise<SseEvent[]> {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      this.ended,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`The stream did not end within ${timeoutMs} ms.`)), timeoutMs);
      }),
    ]).finally(() => clearTimeout(timer));
    return this.events;
  }

  /** Hangs up, as a browser tab being closed would. */
  close(): void {
    this.abort.abort();
  }
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls `check` until it holds or the timeout passes. */
export async function eventually(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("The condition did not hold in time.");
    await sleep(20);
  }
}
