import { describe, expect, it } from "vitest";
import { itinerary } from "@/lib/testing/fixtures";
import {
  applyMove,
  columnDropId,
  columnOf,
  columnsOf,
  dropMove,
  legBetween,
  moveAcross,
  moveWithin,
  overlay,
  stepMove,
  type Columns,
} from "./mix";

const start: Columns = { a: ["s1", "s2", "s3"], b: ["t1", "t2"], c: [] };

describe("where a dragged stop is", () => {
  it("finds the column of a stop or of a column's own drop id", () => {
    expect(columnOf(start, "s2")).toBe("a");
    expect(columnOf(start, columnDropId("c"))).toBe("c");
    expect(columnOf(start, columnDropId("gone"))).toBeNull();
    expect(columnOf(start, "nope")).toBeNull();
  });

  it("columnsOf keeps each itinerary's route order", () => {
    expect(columnsOf([itinerary()])).toEqual({ i1: ["s1", "s2"] });
  });
});

describe("drop positions within a list", () => {
  it("down: takes the place of the stop it is over", () => {
    const after = moveWithin(start, "s1", "s3");
    expect(after.a).toEqual(["s2", "s3", "s1"]);
    expect(dropMove(start, after, "s1")).toEqual({ stopId: "s1", fromItineraryId: "a", toItineraryId: "a", position: 2 });
  });

  it("up: the same, the other way", () => {
    const after = moveWithin(start, "s3", "s2");
    expect(after.a).toEqual(["s1", "s3", "s2"]);
    expect(dropMove(start, after, "s3")?.position).toBe(1);
  });

  it("over its own column: to the end", () => {
    expect(moveWithin(start, "s1", columnDropId("a")).a).toEqual(["s2", "s3", "s1"]);
  });

  it("dropped where it started: no move, and the same object", () => {
    expect(moveWithin(start, "s2", "s2")).toBe(start);
    expect(dropMove(start, start, "s2")).toBeNull();
  });
});

describe("drop positions between lists", () => {
  it("over a stop's upper half: before it; lower half: after it", () => {
    const above = moveAcross(start, "s2", "t1", false);
    expect(above).toEqual({ a: ["s1", "s3"], b: ["s2", "t1", "t2"], c: [] });
    expect(dropMove(start, above, "s2")).toEqual({ stopId: "s2", fromItineraryId: "a", toItineraryId: "b", position: 0 });
    const below = moveAcross(start, "s2", "t2", true);
    expect(dropMove(start, below, "s2")?.position).toBe(2);
  });

  it("over an empty column: its only stop", () => {
    const after = moveAcross(start, "t2", columnDropId("c"), false);
    expect(after.c).toEqual(["t2"]);
    expect(dropMove(start, after, "t2")).toEqual({ stopId: "t2", fromItineraryId: "b", toItineraryId: "c", position: 0 });
  });

  it("then within the new column, the position counts in the target", () => {
    const across = moveAcross(start, "s1", "t1", false);
    const settled = moveWithin(across, "s1", "t2");
    expect(settled.b).toEqual(["t1", "t2", "s1"]);
    expect(dropMove(start, settled, "s1")).toMatchObject({ toItineraryId: "b", position: 2 });
  });

  it("repeating a drag-over in the same column changes nothing", () => {
    const across = moveAcross(start, "s1", "t1", false);
    expect(moveAcross(across, "s1", "t2", true)).toBe(across);
  });
});

describe("the temporary local order", () => {
  it("applyMove shows a menu move before the server answers", () => {
    expect(applyMove(start, { stopId: "s1", fromItineraryId: "a", toItineraryId: "b", position: 1 })).toEqual({
      a: ["s2", "s3"],
      b: ["t1", "s1", "t2"],
      c: [],
    });
    // A position past the end is the end.
    expect(applyMove(start, { stopId: "s1", fromItineraryId: "a", toItineraryId: "a", position: 9 }).a).toEqual(["s2", "s3", "s1"]);
  });

  it("stepMove: up and down within the itinerary, not past either end", () => {
    expect(stepMove(start, "s2", -1)).toEqual({ stopId: "s2", fromItineraryId: "a", toItineraryId: "a", position: 0 });
    expect(stepMove(start, "s1", -1)).toBeNull();
    expect(stepMove(start, "s3", 1)).toBeNull();
  });

  it("is laid over the server's data: removed stops drop out, added ones show at the end", () => {
    const local: Columns = { a: ["s2", "s1", "s3"], b: ["t1", "t2"], c: [] };
    const server: Columns = { a: ["s1", "s3", "s4"], b: ["t1", "t2"] };
    expect(overlay(server, local)).toEqual({ a: ["s1", "s3", "s4"], b: ["t1", "t2"] });
    const moved: Columns = { a: ["s3", "s1"], b: ["t1", "t2"] };
    expect(overlay({ a: ["s1", "s3"], b: ["t1", "t2"] }, moved)).toEqual(moved);
  });

  it("rolls back by dropping the local order: the server's order is what shows", () => {
    const server: Columns = { a: ["s1", "s2"] };
    const local = applyMove(server, { stopId: "s2", fromItineraryId: "a", toItineraryId: "a", position: 0 });
    expect(overlay(server, local).a).toEqual(["s2", "s1"]);
    // On error the screen clears the local order; nothing of it is kept.
    expect(server.a).toEqual(["s1", "s2"]);
  });
});

describe("legs between stops", () => {
  it("finds the server's leg for a pair, the origin as null; undefined when not routed yet", () => {
    const it = itinerary();
    expect(legBetween([it], null, "s1")?.distanceKm).toBe(250.4);
    expect(legBetween([it], "s2", null)?.durationMinutes).toBe(420);
    expect(legBetween([it], "s2", "s1")).toBeUndefined();
  });
});
