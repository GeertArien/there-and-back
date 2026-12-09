import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { shortDate } from "@/lib/format";
import { ferryItinerary, itinerary } from "@/lib/testing/fixtures";
import type { ItineraryView } from "@/lib/types";
import { ItineraryCard } from "./ItineraryCard";

const antwerp = { name: "Antwerp", lat: 51.22, lon: 4.4 };
const noop = { onChoose: () => {}, onCopy: () => {}, onRename: () => {}, onDelete: () => {} };

function render(it: ItineraryView, origin: typeof antwerp | null = antwerp) {
  const html = renderToStaticMarkup(<ItineraryCard itinerary={it} origin={origin} transportMode="car" actions={noop} />);
  // Text only, entities decoded, for readable assertions.
  const text = html
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
  return { html, text };
}

describe("the itinerary card on Itineraries", () => {
  it("shows the name, theme, who made it, the stops with nights and dates, from and back to the origin", () => {
    const { text } = render(itinerary());
    expect(text).toContain("Slow South");
    expect(text).toContain("Cathedral towns and hot springs.");
    expect(text).toContain("By the AI");
    // Dates in the device's own short format.
    const [jul3, jul5, jul8] = ["2027-07-03", "2027-07-05", "2027-07-08"].map((d) => shortDate(d));
    expect(text).toContain(`From Antwerp ${jul3}`);
    expect(text).toContain(`Canterbury 2 nights ${jul3} to ${jul5}`);
    expect(text).toContain(`Bath 3 nights ${jul5} to ${jul8}`);
    expect(text).toContain(`Back to Antwerp ${jul8}`);
  });

  it("leaves dates out while the trip has no start date", () => {
    const undated = itinerary();
    undated.stops = undated.stops.map((s) => ({ ...s, arrivalDate: null, departureDate: null }));
    undated.summary = { ...undated.summary, endDate: null };
    const { text } = render(undated);
    expect(text).toMatch(/Canterbury 2 nights Bath/);
    expect(text).not.toContain("Jul");
  });

  it("shows the totals and the longest leg", () => {
    const { text } = render(itinerary());
    expect(text).toContain("5 nights Driving 14 h 30 · 1,090 km");
    expect(text).toContain("Longest drive: Bath to Antwerp, 7 h");
    // No crossings: no crossing row and no door-to-door row repeating the same figures.
    expect(text).not.toContain("crossing");
    expect(text).not.toContain("Door to door");
  });

  it("counts only driving as driving, with the crossings on a line of their own and door to door under them", () => {
    const it = itinerary();
    // Antwerp → Canterbury by the tunnel, 35 of its 200 minutes and 58.5 of its 250.4 km.
    it.summary = {
      ...it.summary,
      totalDrivingDistanceKm: 1031.9,
      totalDrivingMinutes: 835,
      totalCrossingDistanceKm: 58.5,
      totalCrossingMinutes: 35,
      crossingsCount: 1,
    };
    const { text } = render(it);
    expect(text).toContain("Driving 13 h 55 · 1,032 km 1 crossing 35 min · 58 km Door to door 14 h 30 · 1,090 km");
  });

  it("says only door to door while the crossings are unknown, never driving", () => {
    const it = itinerary();
    it.summary = {
      ...it.summary,
      totalDrivingDistanceKm: null,
      totalDrivingMinutes: null,
      totalCrossingDistanceKm: null,
      totalCrossingMinutes: null,
      crossingsCount: null,
      longestLeg: { index: 2, durationMinutes: 420, drivingMinutes: null },
      // The same day as the server gives it since decision 58: its crossings unknown, so no driving figure.
      longestDrive: { ...itinerary().summary.longestDrive!, drivingMinutes: null, crossingMinutes: null, crossingsKnown: false },
    };
    const { text } = render(it);
    expect(text).toContain("5 nights Door to door 14 h 30 · 1,090 km");
    expect(text).toContain("did not say which part is a ferry or car shuttle train");
    expect(text).toContain("Longest leg: Bath to Antwerp, 7 h door to door");
    expect(text).not.toMatch(/driving/i);
  });

  it("says violations in plain sentences, next to the stop they concern or under the totals", () => {
    const { text } = render(
      itinerary({
        violations: [
          {
            code: "leg_too_long",
            severity: "error",
            message: "…",
            stopId: "s2",
            legIndex: 1,
            details: { leg: { fromName: "Canterbury", toName: "Bath" }, actualMinutes: 250, allowedMinutes: 240 },
          },
          { code: "nights_total_mismatch", severity: "error", message: "…", details: { expected: 6, actual: 5 } },
        ],
      }),
    );
    // The leg's sentence sits with Bath, before the drive home.
    expect(text).toMatch(/Bath 3 nights .* Canterbury to Bath takes 4 h 10 driving, longer than the 4 h limit on driving\. Back to Antwerp/);
    expect(text).toContain("The stops add up to 5 nights, 1 night short of the 6 in the brief.");
  });

  it("not chosen: offers Choose; chosen: says so quietly and offers Unchoose", () => {
    const open = render(itinerary());
    expect(open.text).toContain("Choose this route");
    expect(open.text).not.toContain("Chosen");

    const chosen = render(itinerary({ chosen: true }));
    expect(chosen.text).toContain("Chosen");
    expect(chosen.text).toContain("Unchoose");
    expect(chosen.text).not.toContain("Choose this route");
  });

  it("shows up to three of the route's pictures beside the map, and the stops' stars quietly", () => {
    const pic = (n: number) => ({
      url: `https://x/l${n}.jpg`,
      thumbUrl: `https://x/t${n}.jpg`,
      width: 1280,
      height: 853,
      credit: "Ann",
      license: "CC BY 4.0",
      sourcePageUrl: `https://x/p${n}`,
      placeId: `p${n}`,
      placeName: `Place ${n}`,
    });
    const it = itinerary({ images: [pic(1), pic(2), pic(3), pic(4)] });
    it.stops[1] = { ...it.stops[1]!, stars: 2, starred: true };
    const { html, text } = render(it);
    expect(html).toContain('aria-label="Pictures of Slow South"');
    expect(html.match(/<img /g)).toHaveLength(3);
    expect(html).toContain('src="https://x/t3.jpg"');
    expect(html).not.toContain("https://x/t4.jpg");
    expect(text).toContain("Bath (2 stars: want to)");
    // None: the map alone, as before.
    expect(render(itinerary()).html).not.toContain("<img");
  });

  it("labels the menu and the map for screen readers", () => {
    const { html } = render(itinerary());
    expect(html).toContain('aria-label="Actions for Slow South"');
    expect(html).toContain('aria-label="Map of the route: Antwerp, Canterbury, Bath, Antwerp."');
  });

  it("shows a connection as a quiet row in the sequence, and in the totals", () => {
    const { text } = render(ferryItinerary());
    expect(text).toContain("Ferry · DFDS IJmuiden – Newcastle 1 night on board IJmuiden ferry terminal → North Shields ferry terminal");
    expect(text).toMatch(/North Shields ferry terminal · \S+.* Newcastle upon Tyne 2 nights/);
    expect(text).toContain("5 nights, 1 of them on board");
    expect(text).toContain("1 connection 16 h 15 · about 487 km");
    expect(text).not.toContain("Ferry driving");
  });
});
