import { describe, expect, it } from "vitest";
import { settingsBackTo, settingsFrom } from "./settings-nav";

describe("Settings' way back", () => {
  it("returns to the page it was opened from, query included", () => {
    expect(settingsBackTo(settingsFrom({ pathname: "/trips/t1/route/compare", search: "?hide=i2" }))).toBe("/trips/t1/route/compare?hide=i2");
  });

  it("goes to the trips on a direct visit or with anything unexpected", () => {
    for (const state of [null, undefined, {}, { from: 3 }, { from: "https://elsewhere.test/" }, { from: "//elsewhere.test" }, { from: "/settings" }, { from: "/settings/ai" }]) {
      expect(settingsBackTo(state)).toBe("/trips");
    }
  });
});
