import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NightsBatcher } from "./nights-batcher";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** A send that can be answered by the test. */
function setup() {
  const sent: Array<{ stopId: string; nights: number; label: string; resolve: () => void; reject: () => void }> = [];
  const batcher = new NightsBatcher({
    delayMs: 500,
    send: (stopId, nights, label) =>
      new Promise<void>((resolve, reject) => {
        sent.push({ stopId, nights, label, resolve, reject: () => reject(new Error("nope")) });
      }),
  });
  return { batcher, sent };
}

describe("the nights stepper's batching", () => {
  it("shows each tap at once and sends one request once the taps pause", () => {
    const { batcher, sent } = setup();
    batcher.step("s1", 2, 1, "Bath");
    batcher.step("s1", 2, 1, "Bath");
    vi.advanceTimersByTime(400);
    batcher.step("s1", 2, 1, "Bath");
    expect(batcher.value("s1", 2)).toBe(5);
    expect(batcher.busy("s1")).toBe(true);
    vi.advanceTimersByTime(499);
    expect(sent).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(sent.map((s) => [s.stopId, s.nights, s.label])).toEqual([["s1", 5, "Bath"]]);
  });

  it("never goes below one night", () => {
    const { batcher, sent } = setup();
    batcher.step("s1", 1, -1);
    expect(batcher.value("s1", 1)).toBe(1);
    vi.advanceTimersByTime(1000);
    expect(sent).toHaveLength(0);
  });

  it("ending where the server is sends nothing", () => {
    const { batcher, sent } = setup();
    batcher.step("s1", 3, 1);
    batcher.step("s1", 3, -1);
    vi.advanceTimersByTime(1000);
    expect(sent).toHaveLength(0);
    expect(batcher.busy("s1")).toBe(false);
  });

  it("taps while a request is out are not lost: one more request after it", async () => {
    const { batcher, sent } = setup();
    batcher.step("s1", 2, 1);
    vi.advanceTimersByTime(500);
    expect(sent).toHaveLength(1);
    batcher.step("s1", 2, 1);
    batcher.step("s1", 2, 1);
    vi.advanceTimersByTime(500);
    // Still one: the second waits for the first.
    expect(sent).toHaveLength(1);
    expect(batcher.value("s1", 2)).toBe(5);
    sent[0]!.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.map((s) => s.nights)).toEqual([3, 5]);
    sent[1]!.resolve();
    await vi.advanceTimersByTimeAsync(0);
    // Confirmed: the server's count shows again (the refetch brought 5).
    expect(batcher.busy("s1")).toBe(false);
    expect(batcher.value("s1", 5)).toBe(5);
  });

  it("stops are batched apart", () => {
    const { batcher, sent } = setup();
    batcher.step("s1", 2, 1);
    batcher.step("s2", 4, -1);
    vi.advanceTimersByTime(500);
    expect(sent.map((s) => [s.stopId, s.nights])).toEqual([
      ["s1", 3],
      ["s2", 3],
    ]);
  });

  it("a failed request puts the count back to the server's", async () => {
    const { batcher, sent } = setup();
    const changed = vi.fn();
    batcher.subscribe(changed);
    batcher.step("s1", 2, 1);
    vi.advanceTimersByTime(500);
    sent[0]!.reject();
    await vi.advanceTimersByTimeAsync(0);
    expect(batcher.value("s1", 2)).toBe(2);
    expect(batcher.busy("s1")).toBe(false);
    expect(changed).toHaveBeenCalled();
  });

  it("dispose stops what has not been sent", () => {
    const { batcher, sent } = setup();
    batcher.step("s1", 2, 1);
    batcher.dispose();
    vi.advanceTimersByTime(1000);
    expect(sent).toHaveLength(0);
  });
});
