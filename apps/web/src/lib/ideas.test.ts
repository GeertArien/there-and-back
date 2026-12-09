import { describe, expect, it } from "vitest";
import { placeNotFoundMessage } from "@there-and-back/core";
import { ApiError } from "@/lib/api";
import { ferryItinerary, itinerary, stop } from "@/lib/testing/fixtures";
import { bookAheadEntries, groupBookAhead, linkHost } from "./ideas";
import { fieldError, lookupResult, notFoundText, placeNotFound } from "./places";
import { backTarget } from "./stop-paths";

describe("link host display", () => {
  it("shows the site without www, for http(s) only", () => {
    expect(linkHost("https://www.visitbath.co.uk/things-to-do?x=1")).toBe("visitbath.co.uk");
    expect(linkHost("http://romanbaths.co.uk")).toBe("romanbaths.co.uk");
    expect(linkHost("https://WWW.Example.org/")).toBe("example.org");
    expect(linkHost("javascript:alert(1)")).toBeNull();
    expect(linkHost("ftp://files.example.org")).toBeNull();
    expect(linkHost("not a url")).toBeNull();
    expect(linkHost(null)).toBeNull();
  });
});

describe("book-ahead grouping", () => {
  it("groups by stop in route order, whatever order the summary lists them in", () => {
    const it = itinerary();
    it.summary = {
      ...it.summary,
      bookAhead: [
        { type: "idea" as const, stopId: "s2", placeId: "p-s2", placeName: "Bath", ideaId: "a", title: "Thermae Spa", link: "https://thermaebathspa.com" },
        { type: "idea" as const, stopId: "s1", placeId: "p-s1", placeName: "Canterbury", ideaId: "b", title: "Cathedral tour", link: null },
        { type: "idea" as const, stopId: "s2", placeId: "p-s2", placeName: "Bath", ideaId: "c", title: "Roman Baths", link: null },
      ],
    };
    expect(groupBookAhead(it)).toEqual([
      { stopId: "s1", placeName: "Canterbury", items: [{ ideaId: "b", title: "Cathedral tour", link: null }] },
      {
        stopId: "s2",
        placeName: "Bath",
        items: [
          { ideaId: "a", title: "Thermae Spa", link: "https://thermaebathspa.com" },
          { ideaId: "c", title: "Roman Baths", link: null },
        ],
      },
    ]);
  });

  it("is empty when nothing is flagged", () => {
    expect(groupBookAhead({ stops: [stop("s1", "York", 2)], summary: itinerary().summary })).toEqual([]);
  });
});

describe("place lookups", () => {
  const place = (label: string, lat: number, lon: number) => ({ name: label.split(",")[0]!, label, lat, lon });

  it("matches of the same town are one place; far apart, the people choose", () => {
    expect(lookupResult([])).toEqual({ kind: "none" });
    const york = [place("York, centre", 53.965, -1.074), place("York, station", 53.959, -1.081)];
    expect(lookupResult(york)).toEqual({ kind: "found", place: york[0] });
    const whitby = [place("Whitby, North Yorkshire", 54.486, -0.613), place("Whitby, Yorkshire", 54.484, -0.614), place("Whitby, Cheshire", 53.273, -2.905)];
    expect(lookupResult(whitby)).toEqual({ kind: "choose", places: [whitby[0], whitby[2]] });
  });

  it("says a place was not found in the same words as the server's first sentence", () => {
    expect(placeNotFoundMessage("St Ive").startsWith(`${notFoundText("St Ive")} `)).toBe(true);
  });

  it("reads a place the server could not find, and a field's own message from zod's issues", () => {
    expect(placeNotFound(new ApiError(400, "invalid_input", "Could not find…", { place: "Atlantis" }))).toBe("Atlantis");
    expect(placeNotFound(new ApiError(503, "unavailable", "Down."))).toBeNull();
    const issues = [
      { path: ["link"], message: "Invalid url" },
      { path: ["link"], message: "Use an http or https link." },
    ];
    const err = new ApiError(400, "invalid_input", "The input for add_idea is not valid.", issues);
    expect(fieldError(err, "link")).toBe("Use an http or https link.");
    expect(fieldError(err, "title")).toBeNull();
  });
});

describe("the back link", () => {
  it("goes where the page was opened from, else to Itineraries", () => {
    expect(backTarget("t1", { from: "/trips/t1/route/itineraries" })).toEqual({ to: "/trips/t1/route/itineraries", label: "Itineraries" });
    expect(backTarget("t1", { from: "/trips/t1/route/places" })).toEqual({ to: "/trips/t1/route/places", label: "Places" });
    expect(backTarget("t1", { from: "/trips/t1/route/places/p1" }).label).toBe("Place");
    expect(backTarget("t1", { from: "/trips/t1/route/itineraries/i1/legs/0" }).label).toBe("Back");
    expect(backTarget("t1", { from: "/trips/t1/route/itineraries/i1", label: "Slow South" })).toEqual({
      to: "/trips/t1/route/itineraries/i1",
      label: "Slow South",
    });
    expect(backTarget("t1", { from: "/trips/t1/route/itineraries/i1" }).label).toBe("Itinerary");
    expect(backTarget("t1", { from: "/trips/t1/route/stops/s1" }).label).toBe("Back");
    expect(backTarget("t1", null)).toEqual({ to: "/trips/t1/route/itineraries", label: "Itineraries" });
  });
});

describe("the book-ahead list with connections", () => {
  it("lists each connection where it comes in the route, between the stops' ideas", () => {
    const it = ferryItinerary();
    it.summary = {
      ...it.summary,
      bookAhead: [
        {
          type: "connection" as const,
          connectionId: "c1",
          mode: "ferry" as const,
          title: "DFDS IJmuiden – Newcastle",
          fromName: "IJmuiden ferry terminal",
          toName: "North Shields ferry terminal",
          link: "https://www.dfds.com/en-gb",
          departureDate: "2027-06-26",
        },
        { type: "idea" as const, stopId: "s2", placeId: "p-s2", placeName: "Edinburgh", ideaId: "a", title: "Castle tickets", link: null },
      ],
    };
    expect(bookAheadEntries(it).map((e) => (e.kind === "stop" ? `stop:${e.group.placeName}` : `connection:${e.connection.title}`))).toEqual([
      "connection:DFDS IJmuiden – Newcastle",
      "stop:Edinburgh",
    ]);
  });

  it("is the stops' groups alone without connections", () => {
    const it = itinerary();
    it.summary = { ...it.summary, bookAhead: [{ type: "idea" as const, stopId: "s1", placeId: "p-s1", placeName: "Canterbury", ideaId: "b", title: "Cathedral tour", link: null }] };
    expect(bookAheadEntries(it)).toEqual([{ kind: "stop", group: groupBookAhead(it)[0] }]);
  });
});
