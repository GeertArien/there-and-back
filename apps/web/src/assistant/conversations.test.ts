import { describe, expect, it } from "vitest";
import {
  chooseConversation,
  describePage,
  groupConversations,
  pageSubject,
  placeStarters,
  readRemembered,
  rememberedKey,
  subjectLabel,
  titleFrom,
  writeRemembered,
} from "./conversations";

type Subject = { type: "trip" | "place" | "itinerary"; id: string | null; name: string; exists: boolean };
const conv = (id: string, at: string, subject: Subject = { type: "trip", id: null, name: "UK", exists: true }) => ({
  id,
  lastMessageAt: `2026-12-0${at}T10:00:00.000Z`,
  subject,
});
const bath: Subject = { type: "place", id: "p-bath", name: "Bath", exists: true };
const north: Subject = { type: "itinerary", id: "i1", name: "Scotland & the North", exists: true };

// Oldest to newest: a (1st), b about Bath (2nd), c about Bath (3rd), d about the itinerary (4th), e (5th).
const LIST = [conv("e", "5"), conv("d", "4", north), conv("c", "3", bath), conv("b", "2", bath), conv("a", "1")];

describe("which conversation opens (decision 59)", () => {
  it("is the one this device last had open, while it exists", () => {
    expect(chooseConversation({ conversations: LIST, remembered: "a", subject: null })).toBe("a");
  });

  it("is the trip's latest when the remembered one is gone, or there is none", () => {
    expect(chooseConversation({ conversations: LIST, remembered: "gone", subject: null })).toBe("e");
    expect(chooseConversation({ conversations: LIST, remembered: null, subject: null })).toBe("e");
    // Whatever order the server sent them in.
    expect(chooseConversation({ conversations: [...LIST].reverse(), remembered: null, subject: null })).toBe("e");
  });

  it("is nothing (a new conversation) for a trip without conversations", () => {
    expect(chooseConversation({ conversations: [], remembered: "a", subject: null })).toBeNull();
  });

  it("on a place's page is the newest about it, or the remembered one when that is about it", () => {
    const subject = { type: "place" as const, id: "p-bath" };
    expect(chooseConversation({ conversations: LIST, remembered: "a", subject })).toBe("c");
    expect(chooseConversation({ conversations: LIST, remembered: "b", subject })).toBe("b");
    // Nothing about this place: the usual rule.
    expect(chooseConversation({ conversations: LIST, remembered: "a", subject: { type: "place", id: "p-york" } })).toBe("a");
  });

  it("on an itinerary's page (or one of its legs) is the newest about that itinerary", () => {
    expect(chooseConversation({ conversations: LIST, remembered: "a", subject: pageSubject({ view: "leg", itineraryId: "i1", legIndex: 2 }) })).toBe("d");
  });

  it("keeps what the person picked during this visit, over the page's conversations", () => {
    const subject = { type: "place" as const, id: "p-bath" };
    expect(chooseConversation({ conversations: LIST, remembered: "a", subject, picked: { id: "e" } })).toBe("e");
    // A new conversation they started stays new.
    expect(chooseConversation({ conversations: LIST, remembered: "a", subject, picked: { id: null } })).toBeNull();
    // A picked one deleted since: the rule again.
    expect(chooseConversation({ conversations: LIST, remembered: "a", subject, picked: { id: "gone" } })).toBe("c");
  });

  it("is remembered per device and per trip", () => {
    const values = new Map<string, string>();
    const storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => void values.set(k, v), removeItem: (k: string) => void values.delete(k) };
    writeRemembered(storage, "t1", "c9");
    expect(values.get(rememberedKey("t1"))).toBe("c9");
    expect(readRemembered(storage, "t1")).toBe("c9");
    expect(readRemembered(storage, "t2")).toBeNull();
    writeRemembered(storage, "t1", null);
    expect(readRemembered(storage, "t1")).toBeNull();
    expect(readRemembered(null, "t1")).toBeNull();
  });
});

describe("the list of conversations", () => {
  it("puts the page's conversations first, under its name, then the others; newest first in each", () => {
    const groups = groupConversations(LIST, { type: "place", id: "p-bath" }, "Bath");
    expect(groups.map((g) => [g.heading, g.conversations.map((c) => c.id)])).toEqual([
      ["About Bath", ["c", "b"]],
      ["Other conversations", ["e", "d", "a"]],
    ]);
  });

  it("is one group without a heading when nothing is about the page", () => {
    expect(groupConversations(LIST, null, null).map((g) => [g.heading, g.conversations.map((c) => c.id)])).toEqual([[null, ["e", "d", "c", "b", "a"]]]);
    expect(groupConversations([], null, null)).toEqual([]);
  });

  it("labels a conversation by its place or itinerary, nothing for the whole trip", () => {
    expect(subjectLabel(bath)).toBe("Bath");
    expect(subjectLabel(north)).toBe("Scotland & the North");
    expect(subjectLabel({ type: "trip", name: "UK", exists: true })).toBeNull();
    expect(subjectLabel({ ...bath, exists: false })).toBe("Bath (removed)");
  });
});

describe("the page in words", () => {
  const trip = {
    places: [{ id: "p-bath", name: "Bath" }],
    itineraries: [{ id: "i1", name: "Scotland & the North", stops: [{ stopId: "s1", placeId: "p-bath", placeName: "Bath" }] }],
  };

  it("says what the assistant is looking at, and what a new conversation here would be about", () => {
    expect(describePage({ view: "place", placeId: "p-bath" }, trip)).toEqual({ subject: { type: "place", id: "p-bath", name: "Bath" }, line: "Looking at: Bath" });
    // A stop's page is about its place.
    expect(describePage({ view: "stop", stopId: "s1" }, trip)).toEqual({
      subject: { type: "place", id: "p-bath", name: "Bath" },
      line: "Looking at: Bath in Scotland & the North",
    });
    expect(describePage({ view: "itinerary", itineraryId: "i1" }, trip)).toEqual({
      subject: { type: "itinerary", id: "i1", name: "Scotland & the North" },
      line: "Looking at: Scotland & the North",
    });
    expect(describePage({ view: "leg", itineraryId: "i1", legIndex: 1 }, trip).line).toBe("Looking at: a leg of Scotland & the North");
    expect(describePage({ view: "brief" }, trip)).toEqual({ subject: null, line: "Looking at: the brief" });
    expect(describePage({ view: "sharing" }, trip)).toEqual({ subject: null, line: null });
    expect(describePage(null, trip)).toEqual({ subject: null, line: null });
    // Not loaded yet, or gone: nothing is claimed.
    expect(describePage({ view: "place", placeId: "p-bath" }, null)).toEqual({ subject: null, line: null });
  });
});

describe("starting a conversation about a place", () => {
  it("offers places to eat, things to see and do, and public transport, as plain messages naming the place", () => {
    const starters = placeStarters("Bath");
    expect(starters.map((s) => s.label)).toEqual(["Places to eat", "Things to see and do", "Public transport"]);
    expect(starters.map((s) => s.title)).toEqual(["Places to eat in Bath", "Things to see and do in Bath", "Public transport to and around Bath"]);
    for (const s of starters) expect(s.message).toMatch(/ideas for Bath\.$/);
  });

  it("titles a conversation from its first words, as the server does", () => {
    expect(titleFrom("  Where   to eat? ")).toBe("Where to eat?");
    expect(titleFrom("")).toBe("New conversation");
    const long = titleFrom("Look up a few good places to eat and drink, with a link for each, and save the best");
    expect(long.length).toBeLessThanOrEqual(61);
    expect(long.endsWith("…")).toBe(true);
  });
});
