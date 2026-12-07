import { describe, expect, it } from "vitest";
import { itinerary } from "@/lib/testing/fixtures";
import { applyMove, dropMove, legBetween, orderOf, overlay, sameOrder, shownOrder, stayDates, stepMove } from "./reorder";

const start = ["s1", "s2", "s3", "s4"];

describe("drop positions", () => {
  it("down: takes the slot of the stop it is let go over", () => {
    const move = dropMove(start, "s1", "s3");
    expect(move).toEqual({ stopId: "s1", position: 2 });
    expect(applyMove(start, move!)).toEqual(["s2", "s3", "s1", "s4"]);
  });

  it("up: the same, the other way", () => {
    const move = dropMove(start, "s4", "s2");
    expect(move).toEqual({ stopId: "s4", position: 1 });
    expect(applyMove(start, move!)).toEqual(["s1", "s4", "s2", "s3"]);
  });

  it("to either end", () => {
    expect(applyMove(start, dropMove(start, "s2", "s4")!)).toEqual(["s1", "s3", "s4", "s2"]);
    expect(applyMove(start, dropMove(start, "s3", "s1")!)).toEqual(["s3", "s1", "s2", "s4"]);
  });

  it("where it started, over nothing, or over something unknown: no move", () => {
    expect(dropMove(start, "s2", "s2")).toBeNull();
    expect(dropMove(start, "s2", null)).toBeNull();
    expect(dropMove(start, "s2", "gone")).toBeNull();
  });
});

describe("Move up and Move down", () => {
  it("one place within the list, not past either end", () => {
    expect(stepMove(start, "s2", -1)).toEqual({ stopId: "s2", position: 0 });
    expect(stepMove(start, "s2", 1)).toEqual({ stopId: "s2", position: 2 });
    expect(stepMove(start, "s1", -1)).toBeNull();
    expect(stepMove(start, "s4", 1)).toBeNull();
    expect(stepMove(start, "gone", 1)).toBeNull();
  });

  it("applyMove: a position past the end is the end; an unknown stop changes nothing", () => {
    expect(applyMove(start, { stopId: "s1", position: 9 })).toEqual(["s2", "s3", "s4", "s1"]);
    expect(applyMove(start, { stopId: "gone", position: 0 })).toBe(start);
  });
});

describe("the order shown", () => {
  it("is the server's, the drag's while a stop is held, else the pending move's", () => {
    const pending = ["s2", "s1", "s3", "s4"];
    const drag = ["s4", "s1", "s2", "s3"];
    expect(shownOrder(start, null, null)).toBe(start);
    expect(shownOrder(start, pending, null)).toEqual(pending);
    expect(shownOrder(start, pending, drag)).toBe(drag);
  });

  it("a pending order is laid over the server's: removed stops drop out, added ones show at the end", () => {
    expect(overlay(["s1", "s3", "s5"], ["s3", "s2", "s1"])).toEqual(["s3", "s1", "s5"]);
  });

  it("rolls back by dropping the pending order: the server's order shows again", () => {
    const local = applyMove(start, stepMove(start, "s3", -1)!);
    expect(shownOrder(start, local, null)).toEqual(["s1", "s3", "s2", "s4"]);
    // The move failed: the page clears `pending`, nothing of it is kept.
    expect(shownOrder(start, null, null)).toEqual(start);
    expect(sameOrder(shownOrder(start, null, null), start)).toBe(true);
    expect(sameOrder(local, start)).toBe(false);
  });

  it("orderOf keeps the route order", () => {
    expect(orderOf(itinerary())).toEqual(["s1", "s2"]);
  });
});

describe("legs and dates", () => {
  it("finds the server's leg for a pair, the origin as null; undefined when not routed yet", () => {
    const it = itinerary();
    expect(legBetween([it], null, "s1")?.distanceKm).toBe(250.4);
    expect(legBetween([it], "s2", null)?.durationMinutes).toBe(420);
    expect(legBetween([it], "s2", "s1")).toBeUndefined();
  });

  it("dates follow the nights shown, from the start date; none without one", () => {
    expect(stayDates("2027-07-30", [2, 1])).toEqual([
      { arrival: "2027-07-30", departure: "2027-08-01" },
      { arrival: "2027-08-01", departure: "2027-08-02" },
    ]);
    expect(stayDates(null, [2, 1])).toEqual([null, null]);
  });
});
