import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { DndContext } from "@dnd-kit/core";
import { itinerary } from "@/lib/testing/fixtures";
import type { ItineraryView } from "@/lib/types";
import { MixColumn, type MixColumnProps } from "./MixColumn";

const antwerp = { name: "Antwerp", lat: 51.22, lon: 4.4 };
const noop = () => {};

function render(it: ItineraryView, extra: Partial<MixColumnProps> = {}) {
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <DndContext>
        <MixColumn
          itinerary={it}
          stops={it.stops}
          all={[it]}
          origin={antwerp}
          transportMode="car"
          totalNights={6}
          dragging={false}
          dropTarget={false}
          canMoveTo
          nightsOf={(s) => ({ value: s.nights, pending: false })}
          stopHref={(id) => `/trips/t1/route/stops/${id}`}
          bookAheadHref="/trips/t1/route/itineraries/i1/book-ahead"
          linkState={null}
          stopActions={() => ({ onStep: noop, onMoveUp: noop, onMoveDown: noop, onMoveTo: noop, onEdit: noop, onRemove: noop })}
          onAdd={noop}
          onCopy={noop}
          {...extra}
        />
      </DndContext>
    </MemoryRouter>,
  );
  const text = html
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
  return { html, text };
}

describe("a Mix column", () => {
  it("shows the legs between the stops, from and back to the origin, as quiet lines", () => {
    const { text } = render(itinerary());
    expect(text).toMatch(
      /From Antwerp → Drive from Antwerp to Canterbury: 3 h 20 · 250 km Canterbury .* → Drive from Canterbury to Bath: 4 h 10 · 300 km Bath .* → Drive from Bath to Antwerp: 7 h · 540 km Back to Antwerp/,
    );
  });

  it("shows the totals against the trip's nights", () => {
    const { text } = render(itinerary());
    expect(text).toContain("5 of 6 nights");
    expect(text).toContain("1,090 km · 14 h 30 driving");
  });

  it("says violations next to the stop or leg they concern, and general ones under the totals", () => {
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
          {
            code: "leg_too_long",
            severity: "error",
            message: "…",
            legIndex: 2,
            details: { leg: { fromName: "Bath", toName: "Antwerp" }, actualMinutes: 420, allowedMinutes: 240 },
          },
          { code: "nights_total_mismatch", severity: "error", message: "…", details: { expected: 6, actual: 5 } },
        ],
      }),
    );
    expect(text).toMatch(/Bath .* Canterbury to Bath takes 4 h 10, longer than the 4 h limit\. → Drive from Bath/);
    expect(text).toMatch(/Back to Antwerp Bath to Antwerp takes 7 h, longer than the 4 h limit\./);
    expect(text).toMatch(/5 of 6 nights .* The stops add up to 5 nights, 1 night short of the 6 in the brief\./);
  });

  it("while a move is on its way: placeholder legs for pairs not routed yet, and no stale violations by the stops", () => {
    const it = itinerary({
      violations: [{ code: "leg_too_long", severity: "error", message: "…", stopId: "s2", legIndex: 1, details: { leg: { fromName: "Canterbury", toName: "Bath" }, actualMinutes: 250, allowedMinutes: 240 } }],
    });
    const { text } = render(it, { stops: [it.stops[1]!, it.stops[0]!] });
    expect(text).toContain("Drive from Antwerp to Bath: …");
    expect(text).not.toContain("Canterbury to Bath takes");
  });

  it("labels the handle, the stepper, the menu and the stop link for every stop", () => {
    const { html } = render(itinerary());
    expect(html).toContain('aria-label="Drag Bath"');
    expect(html).toContain('aria-label="Nights in Bath"');
    expect(html).toContain('aria-label="One night less in Bath"');
    expect(html).toContain('aria-label="One night more in Bath"');
    expect(html).toContain('aria-label="Actions for Bath"');
    expect(html).toContain('href="/trips/t1/route/stops/s2"');
    expect(html).toContain('aria-label="Stops of Slow South"');
  });

  it("links to To book ahead only when something is flagged", () => {
    expect(render(itinerary()).text).not.toContain("To book ahead");
    const flagged = itinerary();
    flagged.summary = { ...flagged.summary, bookAhead: [{ stopId: "s2", placeName: "Bath", ideaId: "d", title: "Spa", link: null }] };
    expect(render(flagged).html).toContain('href="/trips/t1/route/itineraries/i1/book-ahead"');
  });
});
