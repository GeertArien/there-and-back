import { describe, expect, it, vi } from "vitest";
import { createSearch } from "./factory.js";
import { FixtureSearch } from "./fixture.js";
import { SearxngSearch } from "./searxng.js";
import { SearchUnavailableError } from "./types.js";

type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function searxng(answer: Response | (() => Promise<Response>)) {
  const fetchMock = vi.fn<FetchFn>(typeof answer === "function" ? answer : async () => answer);
  return { fetchMock, search: new SearxngSearch({ baseUrl: "http://searxng:8080/", fetch: fetchMock, timeoutMs: 50 }) };
}

describe("SearxngSearch", () => {
  it("asks for JSON and maps results to title, url and a trimmed one-line snippet", async () => {
    const long = "word ".repeat(100);
    const { fetchMock, search } = searxng(
      json({
        query: "bath",
        results: [
          { title: "The Roman Baths", url: "https://www.romanbaths.co.uk/", content: "Roman  temple\n and baths.", engine: "x" },
          { title: "Long", url: "http://example.org/long", content: long },
          { title: "No snippet", url: "https://example.org/none" },
        ],
      }),
    );
    const results = await search.search("Bath things to do");
    expect(fetchMock.mock.calls[0]![0]).toBe("http://searxng:8080/search?q=Bath+things+to+do&format=json");
    expect(results[0]).toEqual({ title: "The Roman Baths", url: "https://www.romanbaths.co.uk/", snippet: "Roman temple and baths." });
    expect(results[1]!.snippet.length).toBeLessThanOrEqual(301);
    expect(results[1]!.snippet.endsWith("…")).toBe(true);
    expect(results[2]!.snippet).toBe("");
  });

  it("drops results that are not http(s) links, and duplicates", async () => {
    const { search } = searxng(
      json({
        results: [
          { title: "a", url: "javascript:alert(1)", content: "x" },
          { title: "b", url: "file:///etc/passwd", content: "x" },
          { title: "c", url: "not a url", content: "x" },
          { title: "d", url: "https://ok.example/", content: "x" },
          { title: "d again", url: "https://ok.example/", content: "x" },
        ],
      }),
    );
    expect((await search.search("x")).map((r) => r.url)).toEqual(["https://ok.example/"]);
  });

  it("returns at most `limit` results: 6 by default, never more than 10", async () => {
    const many = { results: Array.from({ length: 20 }, (_, i) => ({ title: `r${i}`, url: `https://e.example/${i}`, content: "" })) };
    const { search } = searxng(async () => json(many));
    expect(await search.search("x")).toHaveLength(6);
    expect(await search.search("x", { limit: 2 })).toHaveLength(2);
    expect(await search.search("x", { limit: 50 })).toHaveLength(10);
  });

  it("explains a 403: the JSON format is probably not enabled in settings.yml", async () => {
    const { search } = searxng(new Response("Forbidden", { status: 403 }));
    const err = await search.search("x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SearchUnavailableError);
    expect((err as Error).message).toMatch(/403.*JSON format is not enabled.*settings\.yml/);
    expect((err as Error).message).not.toContain("q=");
  });

  it("reports other failures as unavailable: server errors, non-JSON, unreachable, timeout", async () => {
    await expect(searxng(new Response("oops", { status: 502 })).search.search("x")).rejects.toThrow(/HTTP 502/);
    await expect(searxng(new Response("<html>", { status: 200 })).search.search("x")).rejects.toThrow(/not JSON/);
    await expect(
      searxng(async () => {
        throw new TypeError("fetch failed", { cause: new Error("ECONNREFUSED") });
      }).search.search("x"),
    ).rejects.toThrow(/could not be reached at searxng:8080: ECONNREFUSED/);
    const slow = new SearxngSearch({
      baseUrl: "http://searxng:8080",
      timeoutMs: 20,
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted")))),
    });
    await expect(slow.search("x")).rejects.toThrow(/did not answer within/);
  });
});

describe("FixtureSearch", () => {
  it("answers from the shipped UK fixture by keyword, deterministically", async () => {
    const search = new FixtureSearch();
    const bath = await search.search("Bath things to do");
    expect(bath[0]).toMatchObject({ title: "The Roman Baths, Bath – official site", url: "https://www.romanbaths.co.uk/" });
    expect(bath.length).toBeGreaterThanOrEqual(2);
    expect(await search.search("Bath things to do")).toEqual(bath);
    expect((await search.search("York Minster"))[0]!.url).toBe("https://yorkminster.org/");
    expect((await search.search("ideas for St Ives"))[0]!.url).toContain("tate-st-ives");
    expect(await search.search("Timbuktu")).toEqual([]);
    expect(await search.search("Bath", { limit: 1 })).toHaveLength(1);
    // "Bath" is a word, not a substring: "bathroom" does not match.
    expect(await search.search("bathroom tiles")).toEqual([]);
  });
});

describe("createSearch", () => {
  it("defaults to SearXNG when SEARXNG_URL is set, else none", () => {
    expect(createSearch({}).provider).toBeNull();
    expect(createSearch({}).describe()).toMatch(/SEARXNG_URL/);
    const s = createSearch({ SEARXNG_URL: "http://searxng:8080/" });
    expect(s.provider).toBeInstanceOf(SearxngSearch);
    expect(s.describe()).toBe("search: searxng (searxng:8080)");
  });

  it("chooses the fixture or none explicitly, and fails fast on bad config", () => {
    expect(createSearch({ SEARCH_PROVIDER: "fixture" }).provider).toBeInstanceOf(FixtureSearch);
    expect(createSearch({ SEARCH_PROVIDER: "none", SEARXNG_URL: "http://s" }).provider).toBeNull();
    expect(() => createSearch({ SEARCH_PROVIDER: "google" })).toThrow(/SEARCH_PROVIDER="google"/);
    expect(() => createSearch({ SEARCH_PROVIDER: "searxng" })).toThrow(/SEARXNG_URL/);
    expect(() => createSearch({ SEARXNG_URL: "searxng" })).toThrow(/SEARXNG_URL/);
    expect(() => createSearch({ SEARXNG_URL: "http://s", SEARCH_TIMEOUT_MS: "0" })).toThrow(/SEARCH_TIMEOUT_MS/);
  });
});
