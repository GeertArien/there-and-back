import { describe, expect, it } from "vitest";
import { TOOLS } from "../tools/index.js";
import { FLOWS } from "./index.js";

describe("FLOWS", () => {
  it("has brief_interview and generate_options, each with a required tripId", () => {
    expect(FLOWS.map((f) => f.name)).toEqual(["brief_interview", "generate_options"]);
    for (const flow of FLOWS) {
      expect(flow.arguments).toEqual([expect.objectContaining({ name: "tripId", required: true })]);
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
      const toolLike = mentioned.filter((m) => !["leg_too_long", "nights_total_mismatch", "leg_unroutable"].includes(m));
      for (const name of toolLike) expect(names, `${flow.name} mentions ${name}`).toContain(name);
    }
  });

  it("refuses to render without a trip id", () => {
    expect(() => FLOWS[0]!.render({})).toThrow(/tripId/);
  });
});
