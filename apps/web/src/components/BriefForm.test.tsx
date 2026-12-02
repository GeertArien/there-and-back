// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { ApiError } from "@/lib/api";
import { trip } from "@/lib/testing/fixtures";
import type { BriefPatch } from "@/lib/types";
import { BriefForm } from "./BriefForm";
import { BriefReadout } from "./BriefReadout";

// React's act() wants to know it runs in a test.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function mount(props: Partial<Parameters<typeof BriefForm>[0]> = {}) {
  const onSave = vi.fn<(patch: BriefPatch) => void>();
  const onCancel = vi.fn();
  act(() => root.render(<BriefForm trip={trip()} onSave={onSave} onCancel={onCancel} {...props} />));
  return { onSave, onCancel };
}

const field = (label: string) => {
  const el = [...container.querySelectorAll("label")].find((l) => l.textContent === label);
  const input = el && container.querySelector<HTMLInputElement | HTMLTextAreaElement>(`#${CSS.escape(el.htmlFor)}`);
  if (!input) throw new Error(`No field labelled ${label}`);
  return input;
};

/** Type into a controlled field the way React listens for it. */
function type(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const submit = () => act(() => container.querySelector("form")!.requestSubmit());

describe("the brief form", () => {
  it("starts from the trip, every field labelled", () => {
    mount();
    expect(field("Title").value).toBe("UK summer");
    expect(field("Start date").value).toBe("2027-07-03");
    expect(field("Starts and ends in").value).toBe("Antwerp");
    expect(field("Nights in total").value).toBe("5");
    expect(field("Interests").value).toBe("coast walks\ncastles");
    expect(container.querySelector('[aria-label="Country code (optional)"]')).not.toBeNull();
  });

  it("saves only what changed", () => {
    const { onSave } = mount();
    type(field("Nights in total"), "21");
    type(field("Constraints"), "no ferries at night\ndog comes along");
    submit();
    expect(onSave).toHaveBeenCalledWith({ totalNights: 21, constraints: ["no ferries at night", "dog comes along"] });
  });

  it("clears the start date with its button", () => {
    const { onSave } = mount();
    const clear = container.querySelector<HTMLButtonElement>('[aria-label="Clear the start date"]')!;
    act(() => clear.click());
    expect(field("Start date").value).toBe("");
    submit();
    expect(onSave).toHaveBeenCalledWith({ startDate: null });
  });

  it("says what to fix next to the field, and does not save", () => {
    const { onSave } = mount();
    type(field("Nights in total"), "0");
    submit();
    expect(onSave).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Use a whole number of nights, at least 1.");
    expect(field("Nights in total").getAttribute("aria-invalid")).toBe("true");
  });

  it("shows an origin the server could not find next to the origin field", () => {
    const { onSave } = mount();
    type(field("Starts and ends in"), "Atlantis");
    submit();
    expect(onSave).toHaveBeenCalledWith({ origin: { name: "Atlantis" } });
    // As the server says it (core's placeNotFoundMessage): for people, then for models.
    const notFound = new ApiError(
      400,
      "invalid_input",
      'Could not find "Atlantis": try another spelling or a nearby town, or add the country. To pick a match yourself, call find_place with the name and pass the chosen place\'s lat and lon.',
      { place: "Atlantis" },
    );
    act(() => root.render(<BriefForm trip={trip()} onSave={onSave} onCancel={() => {}} error={notFound} />));
    const origin = field("Starts and ends in");
    const describedBy = origin.getAttribute("aria-describedby") ?? "";
    const message = describedBy
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent)
      .join(" ");
    expect(message).toContain('Could not find "Atlantis": try another spelling or a nearby town, or add the country.');
    // Only the sentence for people, not the server's hint for models.
    expect(message).not.toContain("find_place");
    expect(origin.getAttribute("aria-invalid")).toBe("true");
    // Editing the name takes the message away.
    type(origin, "Antwerpen");
    expect(container.textContent).not.toContain('Could not find "Atlantis"');
  });

  it("with nothing changed, Save just closes the form", () => {
    const { onSave, onCancel } = mount();
    submit();
    expect(onSave).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalled();
  });
});

describe("the brief, read", () => {
  it("shows the free text first, then the facts, and says what is not set", () => {
    const html = renderToStaticMarkup(
      <BriefReadout trip={trip({ startDate: null, maxDriveHoursPerLeg: 3.5, interests: [] })} />,
    );
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(text.indexOf("Slow, green, a few old towns.")).toBeLessThan(text.indexOf("Start date"));
    expect(text).toContain("Start date Not set");
    expect(text).toContain("Starts and ends in Antwerp");
    expect(text).toContain("Longest drive per leg 3 h 30");
    expect(text).toContain("Interests Not set");
    expect(text).toContain("no ferries at night");
  });
});
