import { describe, expect, it } from "vitest";
import { briefPatch, formValues } from "./brief-form";
import { trip } from "./testing/fixtures";

describe("the brief form's patch", () => {
  it("is empty when nothing changed", () => {
    const t = trip();
    expect(briefPatch(t, formValues(t))).toEqual({ patch: {}, errors: {} });
  });

  it("sends only what changed, with lists one per line", () => {
    const t = trip();
    const { patch, errors } = briefPatch(t, {
      ...formValues(t),
      totalNights: "21",
      maxDriveHours: "3,5",
      interests: "coast walks\n\n  gardens  \n",
    });
    expect(errors).toEqual({});
    expect(patch).toEqual({ totalNights: 21, maxDriveHoursPerLeg: 3.5, interests: ["coast walks", "gardens"] });
  });

  it("clears emptied fields with null", () => {
    const t = trip();
    const { patch } = briefPatch(t, { ...formValues(t), startDate: "", originName: " ", totalNights: "", maxDriveHours: "" });
    expect(patch).toEqual({ startDate: null, origin: null, totalNights: null, maxDriveHoursPerLeg: null });
  });

  it("sends the origin only when its name changed (or a country is given), so the server looks it up", () => {
    const t = trip();
    expect(briefPatch(t, { ...formValues(t), brief: "More castles." }).patch).toEqual({ brief: "More castles." });
    expect(briefPatch(t, { ...formValues(t), originName: "Ghent" }).patch).toEqual({ origin: { name: "Ghent" } });
    expect(briefPatch(t, { ...formValues(t), originCountry: "be" }).patch).toEqual({ origin: { name: "Antwerp", country: "BE" } });
  });

  it("says what to fix instead of sending nonsense", () => {
    const t = trip();
    const { errors } = briefPatch(t, { ...formValues(t), title: " ", totalNights: "2.5", maxDriveHours: "0", originCountry: "BEL" });
    expect(Object.keys(errors).sort()).toEqual(["maxDriveHours", "originCountry", "title", "totalNights"]);
  });
});
