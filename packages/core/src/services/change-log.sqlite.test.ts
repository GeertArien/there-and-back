// The change log and undo, plus the itinerary rules undo has to respect
// (one chosen itinerary, copies with new ids, moves that keep the stop id).
// "Exact prior state" is checked on the database rows themselves.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestServices, type TestServices } from "../testing/index.js";
import type { Actor } from "../tools/types.js";

const me: Actor = { kind: "person", label: "Ann" };
const ai: Actor = { kind: "ai", label: "Claude" };
const BATH = { placeName: "Bath", lat: 51.38106, lon: -2.35901 };
const YORK = { placeName: "York", lat: 53.95996, lon: -1.08729 };
const EDINBURGH = { placeName: "Edinburgh", lat: 55.95325, lon: -3.18827 };

let t: TestServices;

beforeAll(async () => {
  t = await createTestServices();
}, 60_000);

afterAll(async () => {
  await t?.cleanup();
});

/** Every row of a trip, without updatedAt (undo is itself an update). */
async function rows(tripId: string) {
  const db = t.db.prisma;
  const trip = await db.trip.findUniqueOrThrow({ where: { id: tripId }, omit: { updatedAt: true } });
  const itineraries = await db.itinerary.findMany({
    where: { tripId },
    orderBy: { id: "asc" },
    omit: { updatedAt: true },
  });
  const stops = await db.stop.findMany({
    where: { itinerary: { tripId } },
    orderBy: { id: "asc" },
    omit: { updatedAt: true },
  });
  const places = await db.place.findMany({
    where: { tripId },
    orderBy: { id: "asc" },
    omit: { updatedAt: true },
  });
  const ideas = await db.idea.findMany({
    where: { place: { tripId } },
    orderBy: { id: "asc" },
    omit: { updatedAt: true },
  });
  // A comment's updatedAt says when its text was last edited: undo puts it back too.
  const comments = await db.placeComment.findMany({ where: { place: { tripId } }, orderBy: { id: "asc" } });
  return { trip, itineraries, stops, places, ideas, comments };
}

async function placeId(tripId: string, name: string): Promise<string> {
  return (await t.db.prisma.place.findFirstOrThrow({ where: { tripId, name } })).id;
}

async function setup() {
  const { trip } = await t.services.trips.create(me, { title: "UK", totalNights: 5 });
  const { itinerary: a } = await t.services.itineraries.create(me, {
    tripId: trip.id,
    name: "Slow North",
    theme: "North.",
    stops: [
      { ...YORK, nights: 2, description: "Walls", ideas: [{ title: "Minster", bookAhead: true }, { title: "Shambles" }] },
      { ...EDINBURGH, nights: 3, description: "Castle", ideas: [{ title: "Castle" }] },
    ],
  });
  const { itinerary: b } = await t.services.itineraries.create(ai, {
    tripId: trip.id,
    name: "Our mix",
    theme: "Mix.",
    stops: [{ ...BATH, nights: 5, description: "Baths", ideas: [{ title: "Roman Baths", link: "https://example.com" }] }],
  });
  return { tripId: trip.id, a, b };
}

describe("chosen", () => {
  it("is unique per trip", async () => {
    const { tripId, a, b } = await setup();
    await t.services.itineraries.choose(me, a.id);
    await t.services.itineraries.choose(me, b.id);
    const trip = await t.services.trips.get(tripId);
    expect(trip.itineraries.map((i) => [i.id, i.chosen])).toEqual([
      [a.id, false],
      [b.id, true],
    ]);
    // Undo puts the first choice back.
    await t.services.changes.undo(tripId, me);
    const back = await t.services.trips.get(tripId);
    expect(back.itineraries.map((i) => i.chosen)).toEqual([true, false]);
  });
});

describe("copy", () => {
  it("gives new ids to the itinerary and stops, at the same places, and keeps everything else", async () => {
    const { tripId, a } = await setup();
    const placesBefore = await t.db.prisma.place.count({ where: { tripId } });
    const { itinerary: copy } = await t.services.itineraries.copy(me, a.id, "Mine");
    expect(copy).toMatchObject({ name: "Mine", theme: "North.", copiedFromId: a.id, chosen: false });
    expect(copy.id).not.toBe(a.id);
    const strip = (s: (typeof a.stops)[number]) => ({
      placeId: s.placeId,
      placeName: s.placeName,
      lat: s.lat,
      lon: s.lon,
      nights: s.nights,
      description: s.description,
      position: s.position,
      ideas: s.ideas,
    });
    // Same places, so the same ideas (shared, not copied).
    expect(copy.stops.map(strip)).toEqual(a.stops.map(strip));
    const oldIds = new Set(a.stops.map((s) => s.id));
    for (const s of copy.stops) expect(oldIds.has(s.id)).toBe(false);
    expect(await t.db.prisma.place.count({ where: { tripId } })).toBe(placesBefore);
    // The original is untouched.
    expect((await t.services.itineraries.get(a.id)).stops.map((s) => s.id)).toEqual(a.stops.map((s) => s.id));
  });
});

describe("move", () => {
  it("within an itinerary keeps the id and dense positions", async () => {
    const { a } = await setup();
    const york = a.stops[0]!;
    const { itinerary } = await t.services.stops.move(me, york.id, { position: 1 });
    expect(itinerary.stops.map((s) => [s.id, s.position])).toEqual([
      [a.stops[1]!.id, 0],
      [york.id, 1],
    ]);
  });

  it("between itineraries keeps the id and the ideas, dense positions in both", async () => {
    const { a, b } = await setup();
    const york = a.stops[0]!;
    const { itinerary: to, fromItinerary: from } = await t.services.stops.move(me, york.id, {
      toItineraryId: b.id,
      position: 0,
    });
    expect(to.stops.map((s) => [s.id, s.position])).toEqual([
      [york.id, 0],
      [b.stops[0]!.id, 1],
    ]);
    expect(to.stops[0]!.ideas.map((i) => i.id)).toEqual(york.ideas.map((i) => i.id));
    expect(from!.stops.map((s) => [s.id, s.position])).toEqual([[a.stops[1]!.id, 0]]);
  });
});

describe("undo restores the exact earlier rows", () => {
  it("create itinerary", async () => {
    const { tripId } = await setup();
    const before = await rows(tripId);
    await t.services.itineraries.create(me, { tripId, name: "New", theme: "", stops: [{ ...BATH, nights: 1 }] });
    await t.services.changes.undo(tripId, me);
    expect(await rows(tripId)).toEqual(before);
  });

  it("delete itinerary, with its stops and ideas under their original ids", async () => {
    const { tripId, a } = await setup();
    const before = await rows(tripId);
    await t.services.itineraries.delete(me, a.id);
    expect((await rows(tripId)).itineraries).toHaveLength(1);
    const { restoredItineraryIds } = await t.services.changes.undo(tripId, me);
    expect(restoredItineraryIds).toEqual([a.id]);
    expect(await rows(tripId)).toEqual(before);
  });

  it("move between itineraries", async () => {
    const { tripId, a, b } = await setup();
    const before = await rows(tripId);
    await t.services.stops.move(me, a.stops[1]!.id, { toItineraryId: b.id, position: 1 });
    await t.services.changes.undo(tripId, me);
    expect(await rows(tripId)).toEqual(before);
  });

  it("remove stop with ideas", async () => {
    const { tripId, a } = await setup();
    const before = await rows(tripId);
    await t.services.stops.remove(me, a.stops[0]!.id);
    await t.services.changes.undo(tripId, me);
    expect(await rows(tripId)).toEqual(before);
  });

  it("update_brief", async () => {
    const { tripId } = await setup();
    await t.services.trips.updateBrief(me, tripId, { startDate: "2027-07-01", interests: ["tea"], origin: { name: "Ghent" } });
    const before = await rows(tripId);
    await t.services.trips.updateBrief(me, tripId, {
      startDate: null,
      origin: null,
      interests: [],
      constraints: ["no ferries"],
      transportMode: "bicycle",
      maxDriveHoursPerLeg: 3,
    });
    await t.services.changes.undo(tripId, me);
    expect(await rows(tripId)).toEqual(before);
  });

  it("every other kind of mutation", async () => {
    const { tripId, a, b } = await setup();
    const bath = b.stops[0]!.placeId;
    const { commentId } = await t.services.places.addComment(me, bath, "Lovely in the rain.");
    const { place: dover } = await t.services.places.create(ai, { tripId, name: "Dover", lat: 51.12598, lon: 1.31257 });
    const steps: Array<() => Promise<unknown>> = [
      () => t.services.itineraries.update(me, a.id, { name: "Renamed", theme: "New theme" }),
      () => t.services.itineraries.copy(me, b.id),
      () => t.services.itineraries.choose(me, b.id),
      () => t.services.stops.add(me, { itineraryId: a.id, ...BATH, nights: 1, position: 1 }),
      () => t.services.stops.add(me, { itineraryId: a.id, placeName: "London", nights: 1, description: "New." }),
      () => t.services.stops.update(me, a.stops[0]!.id, { nights: 4, placeName: "Bath" }),
      () => t.services.stops.update(me, a.stops[0]!.id, { placeName: "Inverness" }),
      () => t.services.stops.move(me, a.stops[0]!.id, { position: 1 }),
      () => t.services.ideas.add(me, { stopId: a.stops[0]!.id, title: "Walk" }),
      () => t.services.ideas.add(me, { placeId: bath, title: "Thermae Spa", bookAhead: true }),
      () => t.services.ideas.update(me, a.stops[0]!.ideas[0]!.id, { bookAhead: false, link: "https://example.org" }),
      () => t.services.ideas.remove(me, a.stops[0]!.ideas[0]!.id),
      () => t.services.places.update(me, bath, { starred: true }),
      () => t.services.places.update(me, bath, { name: "Bath Spa", description: "Hot springs.", lat: 51.38, lon: -2.36 }),
      () => t.services.places.create(me, { tripId, name: "Ghent", description: "Home." }),
      () => t.services.places.delete(me, dover.id),
      () => t.services.places.addComment(ai, bath, "Book the spa early."),
      () => t.services.places.updateComment(me, commentId, "Lovely, even in the rain."),
      () => t.services.places.removeComment(me, commentId),
    ];
    for (const step of steps) {
      const before = await rows(tripId);
      await step();
      expect(await rows(tripId)).not.toEqual(before);
      await t.services.changes.undo(tripId, me);
      expect(await rows(tripId)).toEqual(before);
    }
  });
});

describe("undo walks back and refuses conflicts", () => {
  it("repeated undo_last_change walks back through the changes, down to the trip's creation", async () => {
    const { tripId, a } = await setup();
    const states = [await rows(tripId)];
    await t.services.stops.update(me, a.stops[0]!.id, { nights: 1 });
    states.push(await rows(tripId));
    await t.services.itineraries.update(me, a.id, { name: "Two" });
    states.push(await rows(tripId));
    await t.services.trips.updateBrief(me, tripId, { totalNights: 9 });

    for (const expected of states.reverse()) {
      await t.services.changes.undo(tripId, me);
      expect(await rows(tripId)).toEqual(expected);
    }
    // Then the two create_itinerary changes, then nothing.
    await t.services.changes.undo(tripId, me);
    await t.services.changes.undo(tripId, me);
    expect((await rows(tripId)).itineraries).toEqual([]);
    await expect(t.services.changes.undo(tripId, me)).rejects.toMatchObject({ code: "conflict" });
    const list = await t.services.changes.list(tripId);
    expect(list.map((c) => c.undone)).toEqual([true, true, true, true, true, false]);
  });

  it("by changeId: allowed when later changes touched other things, refused when they touched the same itinerary or the brief", async () => {
    const { tripId, a, b } = await setup();
    const renameA = await t.services.itineraries.update(me, a.id, { name: "A2" });
    const renameB = await t.services.itineraries.update(me, b.id, { name: "B2" });
    const brief1 = await t.services.trips.updateBrief(me, tripId, { paceRules: "slow" });
    await t.services.stops.update(me, a.stops[0]!.id, { nights: 1 });
    await t.services.trips.updateBrief(me, tripId, { brief: "x" });

    // A later change touched itinerary A.
    await expect(t.services.changes.undo(tripId, me, renameA.changeId)).rejects.toMatchObject({
      code: "conflict",
      details: { blockingChangeIds: [expect.any(String)] },
    });
    // A later change touched the brief.
    await expect(t.services.changes.undo(tripId, me, brief1.changeId)).rejects.toMatchObject({ code: "conflict" });
    // Nothing later touched B: fine, and only B changes.
    const aBefore = await t.services.itineraries.get(a.id);
    await t.services.changes.undo(tripId, me, renameB.changeId);
    expect((await t.services.itineraries.get(b.id)).name).toBe("Our mix");
    expect((await t.services.itineraries.get(a.id)).name).toBe(aBefore.name);
    // Twice is refused; unknown ids are not found.
    await expect(t.services.changes.undo(tripId, me, renameB.changeId)).rejects.toMatchObject({ code: "conflict" });
    await expect(t.services.changes.undo(tripId, me, "nope")).rejects.toMatchObject({ code: "not_found" });
  });

  it("by changeId: a move between itineraries conflicts with a later change to either side", async () => {
    const { tripId, a, b } = await setup();
    const move = await t.services.stops.move(me, a.stops[0]!.id, { toItineraryId: b.id, position: 0 });
    await t.services.itineraries.update(me, b.id, { theme: "changed" });
    await expect(t.services.changes.undo(tripId, me, move.changeId)).rejects.toMatchObject({ code: "conflict" });
  });

  it("by changeId: a change to a place conflicts with a later change to the same place, not with others", async () => {
    const { tripId, a, b } = await setup();
    const bath = b.stops[0]!.placeId;
    const star = await t.services.places.update(me, bath, { starred: true });
    await t.services.itineraries.update(me, a.id, { name: "Elsewhere" });
    await t.services.places.addComment(ai, bath, "Spa first.");
    await expect(t.services.changes.undo(tripId, me, star.changeId)).rejects.toMatchObject({ code: "conflict" });

    const york = a.stops[0]!.placeId;
    const described = await t.services.places.update(me, york, { description: "The Minster." });
    // A later change to another place does not stand in the way.
    await t.services.places.addComment(me, bath, "And the crescent.");
    await t.services.changes.undo(tripId, me, described.changeId);
    expect((await t.services.places.get(york)).description).toBe("Walls");
  });

  it("by changeId: a place made by one change and used by a later one cannot be taken away", async () => {
    const { tripId, a, b } = await setup();
    const added = await t.services.stops.add(me, { itineraryId: a.id, placeName: "London", nights: 1 });
    const london = added.itinerary.stops.at(-1)!.placeId;
    // Another itinerary now uses the place the first change created.
    await t.services.stops.add(me, { itineraryId: b.id, placeId: london, nights: 1 });
    await expect(t.services.changes.undo(tripId, me, added.changeId)).rejects.toMatchObject({ code: "conflict" });
    // Walking back from the newest works, and takes the place away at the end.
    await t.services.changes.undo(tripId, me);
    await t.services.changes.undo(tripId, me);
    expect(await t.db.prisma.place.findUnique({ where: { id: london } })).toBeNull();
  });

  it("by changeId: deleting an itinerary cannot be undone once its now unused place was deleted", async () => {
    const { tripId, b } = await setup();
    const bath = b.stops[0]!.placeId;
    const deleted = await t.services.itineraries.delete(me, b.id);
    await t.services.places.delete(me, bath);
    await expect(t.services.changes.undo(tripId, me, deleted.changeId)).rejects.toMatchObject({ code: "conflict" });
    // Newest first: the place comes back, then the itinerary with its stop at it.
    await t.services.changes.undo(tripId, me);
    await t.services.changes.undo(tripId, me);
    expect((await t.services.itineraries.get(b.id)).stops.map((s) => s.placeId)).toEqual([bath]);
  });
});

describe("places", () => {
  it("one place per spot: the same place in two itineraries is one row with one set of ideas", async () => {
    const { tripId, a } = await setup();
    const { itinerary: c, notices } = await t.services.itineraries.create(me, {
      tripId,
      name: "Again",
      theme: "",
      stops: [{ placeName: "York", nights: 1, description: "Something else.", ideas: [{ title: "Minster", bookAhead: true }, { title: "Walls" }] }],
    });
    expect(c.stops[0]!.placeId).toBe(a.stops[0]!.placeId);
    expect(c.stops[0]!.description).toBe("Walls");
    expect(notices).toEqual([expect.stringMatching(/York was already a place of this trip, so its description was kept/)]);
    // "Minster" was there already; "Walls" is new, and shows in both itineraries.
    expect(c.stops[0]!.ideas.map((i) => i.title)).toEqual(["Minster", "Shambles", "Walls"]);
    expect((await t.services.itineraries.get(a.id)).stops[0]!.ideas.map((i) => i.title)).toEqual(["Minster", "Shambles", "Walls"]);
    expect(await t.db.prisma.place.count({ where: { tripId, name: "York" } })).toBe(1);
  });

  it("a place in use cannot be deleted; the conflict names the itineraries", async () => {
    const { tripId, a } = await setup();
    const york = a.stops[0]!.placeId;
    await t.services.itineraries.copy(me, a.id, "Copy");
    await expect(t.services.places.delete(me, york)).rejects.toMatchObject({
      code: "conflict",
      message: expect.stringMatching(/^York is still used in "Slow North" and "Copy"; remove it/),
    });
    expect(await placeId(tripId, "York")).toBe(york);
  });

  it("removing every stop at a place keeps the place, with its ideas and comments", async () => {
    const { tripId, b } = await setup();
    const bath = b.stops[0]!.placeId;
    await t.services.places.addComment(me, bath, "Go back one day.");
    await t.services.stops.remove(me, b.stops[0]!.id);
    const place = await t.services.places.get(bath);
    expect(place).toMatchObject({ name: "Bath", usedIn: [], ideasCount: 1, commentsCount: 1 });
    expect(place.comments[0]).toMatchObject({ author: me, text: "Go back one day." });
    expect((await t.services.places.list(tripId)).map((p) => p.name)).toContain("Bath");
  });
});

describe("changes made before places were introduced", () => {
  /** A change row as the old code wrote it: snapshots without a version, stops with their own place. */
  async function oldChange(tripId: string, itineraryId: string) {
    return t.db.prisma.change.create({
      data: {
        tripId,
        actorKind: "person",
        actorLabel: "Ann",
        action: "update_stop",
        summary: 'Changed Bath to 3 nights in "Our mix"',
        before: { itineraries: { [itineraryId]: { id: itineraryId, stops: [{ id: "s1", placeName: "Bath", lat: 51.38106, lon: -2.35901, nights: 5, reason: "", ideas: [] }] } } },
        after: { itineraries: { [itineraryId]: { id: itineraryId, stops: [] } } },
      },
    });
  }

  it("cannot be undone: a clear conflict, and nothing is written", async () => {
    const { tripId, b } = await setup();
    const old = await oldChange(tripId, b.id);
    const before = await rows(tripId);
    const message = `That change ("Changed Bath to 3 nights in "Our mix"") was made before places were introduced; it can no longer be undone.`;
    await expect(t.services.changes.undo(tripId, me)).rejects.toMatchObject({ code: "conflict", message });
    await expect(t.services.changes.undo(tripId, me, old.id)).rejects.toMatchObject({ code: "conflict", details: { changeId: old.id } });
    expect(await rows(tripId)).toEqual(before);
    expect((await t.services.changes.list(tripId, 1))[0]).toMatchObject({ id: old.id, undone: false });

    // A newer change is undone as usual; the walk back stops at the old one.
    await t.services.places.update(me, b.stops[0]!.placeId, { starred: true });
    await t.services.changes.undo(tripId, me);
    expect(await rows(tripId)).toEqual(before);
    await expect(t.services.changes.undo(tripId, me)).rejects.toMatchObject({ code: "conflict" });
  });
});

describe("on SQLite, at the same moment", () => {
  it("eight stops added at once all land, with dense positions and one change each", async () => {
    const { tripId, b } = await setup();
    const before = (await t.services.changes.list(tripId, 100)).length;
    await Promise.all(
      Array.from({ length: 8 }, (_, i) => t.services.stops.add(me, { itineraryId: b.id, ...BATH, placeName: `Stop ${i}`, nights: 1 })),
    );
    const { stops } = await t.services.itineraries.get(b.id);
    expect(stops.map((s) => s.position)).toEqual([...Array(9).keys()]);
    expect((await t.services.changes.list(tripId, 100)).length).toBe(before + 8);
  });
});

describe("events", () => {
  it("one per mutation after it is stored, and one per undo", async () => {
    const start = t.emitted.length;
    const { tripId, a } = await setup();
    const update = await t.services.stops.update(me, a.stops[0]!.id, { nights: 1 });
    const fresh = t.emitted.slice(start);
    expect(fresh.map((e) => e.action)).toEqual(["create_trip", "create_itinerary", "create_itinerary", "update_stop"]);
    expect(fresh.at(-1)).toEqual({
      tripId,
      changeId: update.changeId,
      seq: expect.any(Number),
      actor: me,
      action: "update_stop",
      summary: 'Changed York to 1 night in "Slow North"',
    });
    expect(fresh.at(-1)!.seq).toBeGreaterThan(fresh.at(-2)!.seq);

    await t.services.changes.undo(tripId, ai);
    expect(t.emitted.at(-1)).toEqual({
      tripId,
      changeId: update.changeId,
      seq: fresh.at(-1)!.seq,
      actor: ai,
      action: "undo",
      summary: 'Undid: Changed York to 1 night in "Slow North"',
    });
  });

  it("a failed mutation writes no change and emits nothing", async () => {
    const { tripId } = await setup();
    const count = t.emitted.length;
    const changes = (await t.services.changes.list(tripId)).length;
    await expect(t.services.stops.move(me, "nope", { position: 0 })).rejects.toMatchObject({ code: "not_found" });
    expect(t.emitted.length).toBe(count);
    expect((await t.services.changes.list(tripId)).length).toBe(changes);
  });

  it("a throwing listener does not break the mutation", async () => {
    const off = t.events.subscribe(() => {
      throw new Error("listener bug");
    });
    try {
      await expect(t.services.trips.create(me, { title: "Still works" })).resolves.toBeDefined();
    } finally {
      off();
    }
  });
});

describe("activity (what the server's poller reads)", () => {
  it("reports the highest seq and newest undo, and what moved since a point", async () => {
    const { tripId, a } = await setup();
    const start = await t.services.changes.activity(tripId);
    expect(start.changes).toEqual([]);
    expect(start.undoneAt).toBeNull();
    const newest = (await t.services.changes.list(tripId, 1))[0]!;
    expect(start.seq).toBe(newest.seq);

    // Nothing moved: nothing listed.
    expect((await t.services.changes.activity(tripId, { seq: start.seq, undoneAt: null })).changes).toEqual([]);

    const update = await t.services.stops.update(me, a.stops[0]!.id, { nights: 1 });
    const moved = await t.services.changes.activity(tripId, { seq: start.seq, undoneAt: null });
    expect(moved.seq).toBeGreaterThan(start.seq);
    expect(moved.changes).toEqual([
      { id: update.changeId, seq: moved.seq, actor: me, summary: 'Changed York to 1 night in "Slow North"', undoneAt: null },
    ]);

    // An undo moves undoneAt, not seq; the undone change is listed again.
    await t.services.changes.undo(tripId, ai);
    const undone = await t.services.changes.activity(tripId, { seq: moved.seq, undoneAt: null });
    expect(undone.seq).toBe(moved.seq);
    expect(undone.undoneAt).toBeInstanceOf(Date);
    expect(undone.changes).toEqual([expect.objectContaining({ id: update.changeId, undoneAt: undone.undoneAt })]);
    expect((await t.services.changes.activity(tripId, { seq: undone.seq, undoneAt: undone.undoneAt })).changes).toEqual([]);
  });

  it("answers not_found for an unknown trip", async () => {
    await expect(t.services.changes.activity("nope")).rejects.toMatchObject({ code: "not_found" });
  });
});
