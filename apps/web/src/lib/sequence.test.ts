import { describe, expect, it } from "vitest";
import { connection, ferryItinerary, itinerary, stop } from "@/lib/testing/fixtures";
import { itemDates, itemsOf, routeRows, type RouteItem } from "./sequence";

const antwerp = { name: "Antwerp", lat: 51.22, lon: 4.4 };

describe("the items of an itinerary", () => {
  it("follows the server's items, connections in their place", () => {
    expect(itemsOf(ferryItinerary()).map((i) => `${i.type}:${i.id}`)).toEqual(["connection:c1", "stop:s1", "stop:s2"]);
  });

  it("is the stops alone in an answer without items", () => {
    const { stops } = itinerary();
    expect(itemsOf({ stops, items: undefined as never }).map((i) => i.id)).toEqual(["s1", "s2"]);
  });
});

describe("the legs between the items", () => {
  it("matches the server's legs when the order is the server's", () => {
    const it = ferryItinerary();
    const { rows, home } = routeRows(itemsOf(it), antwerp, { server: it.summary.legs });
    // The ferry: the road to its port arrives at it, and it has its own leg.
    expect(rows[0]!.arriving?.index).toBe(0);
    expect(rows[0]!.own).toMatchObject({ type: "connection", index: 1, connectionId: "c1" });
    // Newcastle is reached from the ferry's arrival port, not from Antwerp.
    expect(rows[1]!.arriving).toMatchObject({ fromName: "North Shields ferry terminal", index: 2 });
    expect(rows[2]!.arriving?.index).toBe(3);
    expect(home?.index).toBe(4);
  });

  it("leaves out the road leg when a stop is at the terminal itself", () => {
    const c = connection("c1");
    const port = stop("s1", "North Shields ferry terminal", 1, { placeId: c.toPlaceId, lat: c.toLat, lon: c.toLon });
    const items: RouteItem[] = [
      { type: "connection", id: c.id, connection: c },
      { type: "stop", id: port.id, stop: port },
    ];
    const { rows } = routeRows(items, antwerp);
    expect(rows[1]!.arriving).toBeNull();
  });

  it("keeps a leg between two stops at one place, as before connections", () => {
    const a = stop("s1", "Bath", 1, { placeId: "p-bath" });
    const b = stop("s2", "Bath", 1, { placeId: "p-bath" });
    const { rows } = routeRows(
      [
        { type: "stop", id: a.id, stop: a },
        { type: "stop", id: b.id, stop: b },
      ],
      antwerp,
    );
    expect(rows[1]!.arriving).not.toBeNull();
  });

  it("in a local order, finds each road leg by its two places and the connection by its id, without an index", () => {
    const it = ferryItinerary();
    // Newcastle moved before the ferry, while the move is on its way.
    const [ferry, newcastle, edinburgh] = itemsOf(it);
    const { rows } = routeRows([newcastle!, ferry!, edinburgh!], antwerp, { server: it.summary.legs, legSources: [it] });
    expect(rows[1]!.own?.leg?.connection?.connectionId).toBe("c1");
    expect(rows[1]!.own?.index).toBeNull();
    // Newcastle → IJmuiden was never routed: no figures yet.
    expect(rows[1]!.arriving).toMatchObject({ fromName: "Newcastle upon Tyne", toName: "IJmuiden ferry terminal", leg: undefined });
  });
});

describe("dates per item", () => {
  it("counts the night on board, so the stops after the ferry start a day later", () => {
    const it = ferryItinerary();
    expect(itemDates("2027-06-26", itemsOf(it), (s) => s.nights)).toEqual([
      { arrival: "2027-06-26", departure: "2027-06-27" },
      { arrival: "2027-06-27", departure: "2027-06-29" },
      { arrival: "2027-06-29", departure: "2027-07-01" },
    ]);
  });
});
