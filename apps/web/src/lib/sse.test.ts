import { describe, expect, it } from "vitest";
import { parseSse, readSse, type SseMessage } from "./sse";

/** Feed chunks one by one, as a stream reader would. */
function feed(chunks: string[]): SseMessage[] {
  let rest = "";
  const out: SseMessage[] = [];
  for (const chunk of chunks) {
    const parsed = parseSse(rest + chunk);
    out.push(...parsed.messages);
    rest = parsed.rest;
  }
  return out;
}

describe("parseSse", () => {
  it("reads the server's hello and change events", () => {
    const text =
      'event: hello\ndata: {"tripId":"t1","seq":4}\n\n' +
      'event: change\ndata: {"tripId":"t1","seq":5,"summary":"Chose \\"A\\""}\n\n';
    const { messages, rest } = parseSse(text);
    expect(messages).toEqual([
      { event: "hello", data: '{"tripId":"t1","seq":4}' },
      { event: "change", data: '{"tripId":"t1","seq":5,"summary":"Chose \\"A\\""}' },
    ]);
    expect(rest).toBe("");
  });

  it("keeps an unfinished message for the next chunk, however the text is split", () => {
    const text = 'event: change\ndata: {"a":1}\n\nevent: hello\ndata: {"b":2}\n\n';
    const whole = feed([text]);
    for (let cut = 1; cut < text.length; cut++) {
      expect(feed([text.slice(0, cut), text.slice(cut)])).toEqual(whole);
    }
    expect(parseSse('event: change\ndata: {"a"').messages).toEqual([]);
  });

  it("skips comment lines such as the ping, and blocks with no data", () => {
    expect(parseSse(": ping\n\n: ping\n\nevent: hello\n: note\ndata: x\n\n").messages).toEqual([
      { event: "hello", data: "x" },
    ]);
  });

  it("accepts \\r\\n and \\r line ends, also when \\r\\n is split across chunks", () => {
    expect(feed(["event: hello\r\ndata: x\r\n\r\n"])).toEqual([{ event: "hello", data: "x" }]);
    // A final \r might be half of \r\n, so it waits for the next chunk to decide.
    expect(feed(["event: hello\rdata: x\r\r", ": ping"])).toEqual([{ event: "hello", data: "x" }]);
    expect(feed(["event: hello\r\ndata: x\r", "\n\r", "\n"])).toEqual([{ event: "hello", data: "x" }]);
  });

  it("joins several data lines, defaults the event to 'message', keeps the id, and drops one leading space only", () => {
    expect(parseSse("data: a\ndata:  b\nid: 7\n\n").messages).toEqual([{ event: "message", data: "a\n b", id: "7" }]);
  });
});

describe("readSse", () => {
  const body = (chunks: string[], fail = false) => {
    const encoder = new TextEncoder();
    let i = 0;
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        if (i < chunks.length) controller.enqueue(encoder.encode(chunks[i++]!));
        else if (fail) controller.error(new TypeError("network error"));
        else controller.close();
      },
    });
  };

  it("hands on each message of a whole body, split anywhere", async () => {
    const out: SseMessage[] = [];
    await readSse(body(["event: a\nda", "ta: 1\n\n: ping\n\nevent: b\ndata: 2\n", "\n"]), (m) => out.push(m));
    expect(out).toEqual([
      { event: "a", data: "1" },
      { event: "b", data: "2" },
    ]);
  });

  it("rejects when the connection breaks, after what came before", async () => {
    const out: SseMessage[] = [];
    await expect(readSse(body(["event: a\ndata: 1\n\n"], true), (m) => out.push(m))).rejects.toThrow();
    expect(out).toHaveLength(1);
  });

  it("ends a pending read when the signal aborts", async () => {
    const abort = new AbortController();
    const hanging = new ReadableStream<Uint8Array>({ pull: () => new Promise(() => {}) });
    const reading = readSse(hanging, () => {}, abort.signal);
    abort.abort();
    await expect(reading).resolves.toBeUndefined();
  });
});
