import type { FastifyReply } from "fastify";

/** One open server-sent-events response. */
export interface SseStream {
  /** True once the response ended, from either side. */
  readonly closed: boolean;
  /** Writes `event: <name>` and `data: <json>`; does nothing once closed. */
  send(event: string, data: unknown): void;
  /** Ends the response from the server's side. */
  end(): void;
  /** Runs once when the stream ends, whichever side ended it. */
  onClose(fn: () => void): void;
}

export interface SseOptions {
  /**
   * How often to write a `: ping` comment, so a proxy does not close a
   * stream that is quiet for a while. Default 25 s.
   */
  pingMs?: number;
}

const HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  // nginx (and SWAG) buffer responses unless told not to.
  "X-Accel-Buffering": "no",
  Connection: "keep-alive",
} as const;

/**
 * The app's open SSE responses. Shared by the events and chat routes, so the
 * app can end them all when it closes: an open stream would otherwise keep
 * `app.close()` waiting for the client to hang up.
 */
export class SseStreams {
  private readonly open = new Set<SseStream>();
  private readonly pingMs: number;

  constructor(options: SseOptions = {}) {
    this.pingMs = options.pingMs ?? 25_000;
  }

  /** How many streams are open (for tests). */
  get size(): number {
    return this.open.size;
  }

  /**
   * Takes the response over from Fastify and starts the stream. Status,
   * auth and every other check must have happened before this.
   */
  start(reply: FastifyReply): SseStream {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, HEADERS);
    // Send the headers now, so the client sees the stream start before the
    // first event.
    res.flushHeaders();

    const callbacks: Array<() => void> = [];
    let closed = false;
    const write = (chunk: string) => {
      if (!closed && !res.writableEnded) res.write(chunk);
    };
    const ping = setInterval(() => write(": ping\n\n"), this.pingMs);
    ping.unref();

    const stream: SseStream = {
      get closed() {
        return closed;
      },
      // JSON.stringify never writes a raw newline, so one data line is enough.
      send: (event, data) => write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
      end: () => {
        if (!res.writableEnded) res.end();
        finish();
      },
      onClose: (fn) => {
        if (closed) fn();
        else callbacks.push(fn);
      },
    };

    const finish = () => {
      if (closed) return;
      closed = true;
      clearInterval(ping);
      this.open.delete(stream);
      for (const fn of callbacks.splice(0)) {
        try {
          fn();
        } catch {
          // A cleanup callback must not keep the others from running.
        }
      }
    };
    // 'close' fires when the response is done or the client went away.
    res.on("close", finish);
    this.open.add(stream);
    return stream;
  }

  /** Ends every open stream; the app calls this when it closes. */
  closeAll(): void {
    for (const stream of [...this.open]) stream.end();
  }
}
