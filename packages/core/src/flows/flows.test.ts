import { describe, expect, it } from "vitest";
import { TOOLS } from "../tools/index.js";
import { FLOWS, mixOptions } from "./index.js";

const VIOLATION_CODES = ["leg_too_long", "nights_total_mismatch", "leg_unroutable", "connection_duration_missing"];

describe("FLOWS", () => {
  it("has brief_interview, generate_options and mix_options, each with a required tripId first", () => {
    expect(FLOWS.map((f) => f.name)).toEqual(["brief_interview", "generate_options", "mix_options"]);
    for (const flow of FLOWS) {
      expect(flow.arguments[0]).toEqual(expect.objectContaining({ name: "tripId", required: true }));
      expect(flow.arguments.filter((a) => a.required).map((a) => a.name)).toEqual(["tripId"]);
      expect(flow.title).not.toBe("");
      expect(flow.description).not.toBe("");
    }
  });

  it("renders the trip id into the instructions and only names tools that exist", () => {
    const names = new Set(TOOLS.map((t) => t.name));
    for (const flow of FLOWS) {
      const text = flow.render({ tripId: "trip_123" });
      expect(text).toContain('"trip_123"');
      const mentioned = text.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? [];
      const toolLike = mentioned.filter((m) => !VIOLATION_CODES.includes(m));
      for (const name of toolLike) expect(names, `${flow.name} mentions ${name}`).toContain(name);
    }
  });

  it("keeps ferries and shuttle trains out of driving, and the drive limit on driving", () => {
    const generate = FLOWS.find((f) => f.name === "generate_options")!.render({ tripId: "t" });
    expect(generate).toMatch(/"X km of driving plus a Y km ferry", never count a ferry or shuttle train as driving/);
    expect(generate).toMatch(/leg_too_long: .* The limit is on driving time; ferries, shuttle trains and connections do not count, but drives either side of a daytime connection count as one day\./);
    const mix = mixOptions.render({ tripId: "t" });
    expect(mix).toMatch(/Report driving and crossings \(ferries, shuttle trains\) apart; a crossing is never driving/);
    expect(mix).toMatch(/leg_too_long: .* The limit is on driving time; crossings and connections do not count/);
    expect(FLOWS[0]!.render({ tripId: "t" })).toMatch(/Time on a ferry or the Channel Tunnel shuttle does not count/);
  });

  it("adds a chosen ferry, flight, train or coach as a connection with a timetable duration, never a guessed one", () => {
    const generate = FLOWS.find((f) => f.name === "generate_options")!.render({ tripId: "t" });
    expect(generate).toMatch(/particular ferry, flight, train or coach .* add it as a connection/);
    expect(generate).toMatch(/published timetable, with that page as the link; never guess a duration/);
    expect(generate).toMatch(/nights_total_mismatch: .* counting nights on board/);
    expect(generate).toMatch(/connection_duration_missing: look up the timetable/);
    expect(generate).toMatch(/within a stop \(tram, bus, taxi\) is not a connection/);
    const mix = mixOptions.render({ tripId: "t" });
    expect(mix).toMatch(/its connections/);
    expect(mix).toMatch(/connections: keep a source's connection .* beforeStopIndex/);
    expect(mix).toMatch(/Do not invent a connection or a duration/);
  });

  it("reuses the trip's places, the most stars first, and names a place with stars left out", () => {
    const generate = FLOWS.find((f) => f.name === "generate_options")!.render({ tripId: "t" });
    expect(generate).toMatch(/call list_places/);
    expect(generate).toMatch(/Reuse the trip's places where they fit \(give placeId\); prefer places with stars, the most first/);
    expect(generate).toMatch(/If a place with stars is in none of the options, say which and why, the most stars first/);
    const mix = mixOptions.render({ tripId: "t" });
    expect(mix).toMatch(/Prefer a place the trip already has .*the most stars first/);
    expect(mix).toMatch(/any place with stars of the sources you left out and why/);
    // The interview is about the brief only.
    expect(FLOWS[0]!.render({ tripId: "t" })).not.toMatch(/place_|list_places|stars/);
  });

  it("refuses to render without a trip id", () => {
    for (const flow of FLOWS) expect(() => flow.render({})).toThrow(/tripId/);
  });
});

describe("mix_options", () => {
  it("is titled and described in one sentence, with an optional request argument", () => {
    expect(mixOptions.title).toBe("Mix options");
    expect(mixOptions.description.match(/[.!?](\s|$)/g)).toHaveLength(1);
    expect(mixOptions.arguments).toEqual([
      expect.objectContaining({ name: "tripId", required: true }),
      expect.objectContaining({ name: "request", required: false }),
    ]);
  });

  it("without a request: reads the trip and asks one question naming the itineraries", () => {
    const text = mixOptions.render({ tripId: "trip_1" });
    expect(text).toContain("They have not said yet what to mix.");
    expect(text).not.toContain('"""');
    expect(text).toMatch(/get_trip with tripId "trip_1"/);
    expect(text).toMatch(/ask ONE short question that names the itineraries/);
  });

  it("with a request: quotes the people's words", () => {
    const text = mixOptions.render({ tripId: "trip_1", request: "  the coast from Southern Coasts and Wales from Wales and the Marches " });
    expect(text).toContain('"""\nthe coast from Southern Coasts and Wales from Wales and the Marches\n"""');
    expect(text).not.toContain("They have not said yet");
  });

  it("builds one new itinerary from copies, leaves the sources alone, fixes violations and reports from the tools", () => {
    const text = mixOptions.render({ tripId: "trip_1" });
    for (const rule of [
      /ONE create_itinerary call/,
      /copyFromStopId/,
      /one loop from the origin and back to it, without going back and forth/,
      /Add a new stop with placeName only when the parts need one/,
      /Never change, move or delete anything in the source itineraries/,
      /nights_total_mismatch: rebalance the nights with update_stop/,
      /leg_too_long: change the order with move_stop/,
      /Never state a distance or a driving time from memory/,
      /which stops came from which itinerary/,
      /choose_itinerary/,
      /Normally that is two; mix more only when they ask for it/,
    ]) {
      expect(text).toMatch(rule);
    }
  });
});
