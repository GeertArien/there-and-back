import { describe, expect, it } from "vitest";
import { ferryItinerary, itinerary } from "@/lib/testing/fixtures";
import { applyMove, dropMove, orderOf, overlay, sameOrder, shownOrder, stayDates, stepMove, stopNumberIn } from "./reorder";

const start = ["s1", "s2", "s3", "s4"];

describe("drop positions", () => {
  it("down: takes the slot of the stop it is let go over", () => {
    const move = dropMove(start, "s1", "s3");
    expect(move).toEqual({ id: "s1", position: 2 });
    expect(applyMove(start, move!)).toEqual(["s2", "s3", "s1", "s4"]);
  });

  it("up: the same, the other way", () => {
    const move = dropMove(start, "s4", "s2");
    expect(move).toEqual({ id: "s4", position: 1 });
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
    expect(stepMove(start, "s2", -1)).toEqual({ id: "s2", position: 0 });
    expect(stepMove(start, "s2", 1)).toEqual({ id: "s2", position: 2 });
    expect(stepMove(start, "s1", -1)).toBeNull();
    expect(stepMove(start, "s4", 1)).toBeNull();
    expect(stepMove(start, "gone", 1)).toBeNull();
  });

  it("applyMove: a position past the end is the end; an unknown stop changes nothing", () => {
    expect(applyMove(start, { id: "s1", position: 9 })).toEqual(["s2", "s3", "s4", "s1"]);
    expect(applyMove(start, { id: "gone", position: 0 })).toBe(start);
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
  it("dates follow the nights shown, from the start date; none without one", () => {
    expect(stayDates("2027-07-30", [2, 1])).toEqual([
      { arrival: "2027-07-30", departure: "2027-08-01" },
      { arrival: "2027-08-01", departure: "2027-08-02" },
    ]);
    expect(stayDates(null, [2, 1])).toEqual([null, null]);
  });
});

describe("moves in a route with connections", () => {
  // The owner's route: the ferry over, five stops, the ferry home.
  const route = ["ferryOver", "newcastle", "edinburgh", "pitlochry", "alnwick", "york", "ferryHome"];
  const stops = new Set(["newcastle", "edinburgh", "pitlochry", "alnwick", "york"]);

  it("reads the order from the items, stops and connections together", () => {
    expect(orderOf(ferryItinerary())).toEqual(["c1", "s1", "s2"]);
    // Without items (an older answer) it is the stops alone, as before connections.
    expect(orderOf({ stops: itinerary().stops })).toEqual(["s1", "s2"]);
  });

  it("counts a connection as a position, as the server does", () => {
    // York let go over the ferry home: York goes last, after the ferry.
    const move = dropMove(route, "york", "ferryHome");
    expect(move).toEqual({ id: "york", position: 6 });
    expect(applyMove(route, move!)).toEqual(["ferryOver", "newcastle", "edinburgh", "pitlochry", "alnwick", "ferryHome", "york"]);
    // Newcastle let go over the ferry over: first, before the ferry.
    expect(applyMove(route, dropMove(route, "newcastle", "ferryOver")!)).toEqual([
      "newcastle",
      "ferryOver",
      "edinburgh",
      "pitlochry",
      "alnwick",
      "york",
      "ferryHome",
    ]);
  });

  it("moves a connection itself, past a stop", () => {
    const move = dropMove(route, "ferryHome", "york");
    expect(move).toEqual({ id: "ferryHome", position: 5 });
    expect(applyMove(route, move!).slice(4)).toEqual(["alnwick", "ferryHome", "york"]);
  });

  it("steps one place past a stop or a connection alike", () => {
    expect(stepMove(route, "newcastle", -1)).toEqual({ id: "newcastle", position: 0 });
    expect(stepMove(route, "ferryOver", 1)).toEqual({ id: "ferryOver", position: 1 });
    expect(stepMove(route, "ferryOver", -1)).toBeNull();
    expect(stepMove(route, "ferryHome", 1)).toBeNull();
  });

  it("numbers stops among the stops only, for the message after a move", () => {
    expect(stopNumberIn(route, stops, "newcastle")).toBe(1);
    expect(stopNumberIn(route, stops, "york")).toBe(5);
    expect(stopNumberIn(applyMove(route, { id: "york", position: 1 }), stops, "york")).toBe(1);
    expect(stopNumberIn(route, stops, "ferryHome")).toBeNull();
  });

  it("dates a night on board like a night at a stop", () => {
    expect(stayDates("2027-06-26", [1, 2])).toEqual([
      { arrival: "2027-06-26", departure: "2027-06-27" },
      { arrival: "2027-06-27", departure: "2027-06-29" },
    ]);
    // A daytime crossing departs and arrives on the same day.
    expect(stayDates("2027-06-26", [0, 2])[0]).toEqual({ arrival: "2027-06-26", departure: "2027-06-26" });
  });
});
