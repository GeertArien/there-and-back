// Test-only helpers for the geo providers: a scripted fake fetch and a fake
// clock, so provider tests run offline and without real waiting.
import { readFileSync } from "node:fs";
import type { FetchLike } from "./http.js";

export interface FakeCall {
  url: string;
  init: RequestInit | undefined;
}

export type FakeAnswer =
  | { status: number; body?: unknown; text?: string; headers?: Record<string, string> }
  | { throws: Error }
  | { hang: true };

/** Answers requests in order from `answers`; the last one repeats. */
export function fakeFetch(answers: FakeAnswer[]): FetchLike & { calls: FakeCall[] } {
  const calls: FakeCall[] = [];
  const fn = async (url: string, init?: RequestInit): Promise<Response> => {
    calls.push({ url, init });
    const answer = answers[Math.min(calls.length - 1, answers.length - 1)];
    if (!answer) throw new Error("fakeFetch has no answers");
    if ("throws" in answer) throw answer.throws;
    if ("hang" in answer) {
      // Like a server that never answers: only the abort signal ends it.
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    }
    const text = answer.text ?? (answer.body === undefined ? "" : JSON.stringify(answer.body));
    return new Response(text, { status: answer.status, headers: answer.headers });
  };
  return Object.assign(fn, { calls });
}

/** A clock whose sleep advances time instead of waiting. */
export function fakeClock(start = 1_000_000) {
  let t = start;
  const sleeps: number[] = [];
  return {
    now: () => t,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      t += ms;
    },
    advance: (ms: number) => {
      t += ms;
    },
    sleeps,
  };
}

export function readSample(name: string): string {
  return readFileSync(new URL(`./fixtures/samples/${name}`, import.meta.url), "utf8");
}
