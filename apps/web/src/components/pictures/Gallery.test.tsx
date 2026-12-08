// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { PlaceDetail } from "@/components/place/PlaceDetail";
import { createQueryClient } from "@/lib/query-client";
import { settingsStore } from "@/lib/stores/settings";
import { fakeFetch, json, type SentRequest } from "@/lib/testing/fake-fetch";
import { place } from "@/lib/testing/fixtures";
import type { PlaceImage } from "@/lib/types";
import { Gallery, type GalleryActions } from "./Gallery";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  settingsStore.save({ name: "Ann", token: "" });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const picture = (n: number, extra: Partial<PlaceImage> = {}): PlaceImage => ({
  url: `https://upload.example/large-${n}.jpg`,
  thumbUrl: `https://upload.example/thumb-${n}.jpg`,
  width: 1280,
  height: 853,
  title: `File:Bath picture ${n}.jpg`,
  credit: `Author ${n}`,
  license: "CC BY-SA 4.0",
  licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
  sourcePageUrl: `https://commons.example/wiki/File:Bath_${n}.jpg`,
  ...extra,
});

const text = () => container.textContent!.replace(/\s+/g, " ");
const byLabel = (label: string) => container.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const attribution = () => container.querySelector("[data-attribution]")!;

function mount(images: PlaceImage[], options: { pending?: boolean; actions?: GalleryActions } = {}) {
  act(() => root.render(<Gallery placeName="Bath" images={images} pending={options.pending} actions={options.actions} />));
}

/** Radix menus open from the keyboard in a test DOM; a pointer needs layout. */
function openMenu(trigger: HTMLElement) {
  act(() => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}
const menuItem = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((i) => i.textContent?.trim() === label);

describe("a place's gallery", () => {
  it("shows one picture at a time; next and previous move through them, and so do the arrow keys", () => {
    mount([picture(1), picture(2), picture(3)]);
    expect(byLabel("Pictures of Bath")!.getAttribute("aria-roledescription")).toBe("slideshow");
    expect(text()).toContain("1 / 3");
    expect(byLabel("Previous picture")!.hasAttribute("disabled")).toBe(true);
    act(() => byLabel("Next picture")!.click());
    expect(text()).toContain("2 / 3");
    expect(attribution().textContent).toBe("Author 2, CC BY-SA 4.0");
    act(() => byLabel("Next picture")!.click());
    expect(byLabel("Next picture")!.hasAttribute("disabled")).toBe(true);
    act(() => void byLabel("Picture 3 of 3")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })));
    expect(text()).toContain("2 / 3");
    act(() => byLabel("Previous picture")!.click());
    expect(text()).toContain("1 / 3");
  });

  it("always says who made the shown picture and its licence, linked to the picture's page", () => {
    mount([picture(1)]);
    const links = [...attribution().querySelectorAll("a")];
    expect(attribution().textContent).toBe("Author 1, CC BY-SA 4.0");
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "https://commons.example/wiki/File:Bath_1.jpg",
      "https://creativecommons.org/licenses/by-sa/4.0/",
    ]);
    expect(links[0]!.getAttribute("rel")).toBe("noopener noreferrer");
    // One picture: nothing to move between.
    expect(byLabel("Next picture")).toBeNull();
    mount([picture(1, { credit: "", licenseUrl: null })]);
    expect(attribution().textContent).toBe("Unknown author, CC BY-SA 4.0");
  });

  it("loads pictures politely: lazily after the first, sized, without a referrer, with alt text from the place and the picture", () => {
    mount([picture(1), picture(2)]);
    const [first, second] = [...container.querySelectorAll("img")];
    expect(first!.getAttribute("loading")).toBe("eager");
    expect(second!.getAttribute("loading")).toBe("lazy");
    expect(second!.getAttribute("decoding")).toBe("async");
    expect(second!.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(second!.getAttribute("width")).toBe("1280");
    expect(second!.getAttribute("alt")).toBe("Bath: Bath picture 2");
  });

  it("while pictures are looked up: a calm placeholder; with none: nothing at all", () => {
    mount([], { pending: true });
    expect(container.querySelector('[role="status"]')!.textContent).toBe("Looking for pictures of Bath…");
    mount([]);
    expect(container.innerHTML).toBe("");
  });

  it("a picture that does not load takes its frame away", () => {
    mount([picture(1)]);
    act(() => void container.querySelector("img")!.dispatchEvent(new Event("error")));
    expect(container.querySelector("img")).toBeNull();
    // No broken-image icon: the picture's own frame goes, the slideshow keeps its size for the others.
    expect(container.querySelector("[data-picture]")).toBeNull();
  });

  it("a tap opens the picture larger, with its attribution", () => {
    mount([picture(1), picture(2)]);
    act(() => byLabel("Show Bath: Bath picture 1 larger")!.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.querySelector("img")!.getAttribute("src")).toBe("https://upload.example/large-1.jpg");
    expect(dialog.querySelector("[data-attribution]")!.textContent).toBe("Author 1, CC BY-SA 4.0");
  });

  it("its menu: use as cover (not for the cover itself), hide, hidden pictures, look again", () => {
    const actions = { hiddenCount: 1, onCover: vi.fn(), onHide: vi.fn(), onShowHidden: vi.fn(), onRefresh: vi.fn() };
    mount([picture(1), picture(2)], { actions });
    openMenu(byLabel("Picture options for Bath")!);
    expect(menuItem("Use as cover")).toBeUndefined();
    expect(menuItem("Hidden pictures (1)")).toBeDefined();
    act(() => menuItem("Hide this picture")!.click());
    expect(actions.onHide).toHaveBeenCalledWith(expect.objectContaining({ url: "https://upload.example/large-1.jpg" }));

    act(() => byLabel("Next picture")!.click());
    openMenu(byLabel("Picture options for Bath")!);
    act(() => menuItem("Use as cover")!.click());
    expect(actions.onCover).toHaveBeenCalledWith(expect.objectContaining({ url: "https://upload.example/large-2.jpg" }));
    openMenu(byLabel("Picture options for Bath")!);
    act(() => menuItem("Look for pictures again")!.click());
    expect(actions.onRefresh).toHaveBeenCalled();
  });
});

describe("pictures on a place's page", () => {
  function mountPage(extra: Parameters<typeof place>[0]) {
    const { sent } = fakeFetch((req: SentRequest) =>
      req.method === "GET" ? json(200, place(extra)) : json(200, { changeId: "c9", place: place(extra) }),
    );
    act(() =>
      root.render(
        <QueryClientProvider client={createQueryClient()}>
          <MemoryRouter>
            <PlaceDetail tripId="t1" place={place(extra)} />
          </MemoryRouter>
        </QueryClientProvider>,
      ),
    );
    return sent;
  }
  const patches = (sent: SentRequest[]) => sent.filter((r) => r.method !== "GET").map((r) => ({ method: r.method, url: r.url, body: r.body }));

  it("hiding the shown picture sends the whole hidden list, and the cover goes with it when it was the cover", async () => {
    const sent = mountPage({ images: [picture(1), picture(2)], hiddenImages: [picture(3)], coverImageUrl: picture(1).url });
    openMenu(byLabel("Picture options for Bath")!);
    act(() => menuItem("Hide this picture")!.click());
    await vi.waitFor(() =>
      expect(patches(sent)).toEqual([
        { method: "PATCH", url: "/api/places/p-bath", body: { hiddenImageUrls: [picture(3).url, picture(1).url], coverImageUrl: null } },
      ]),
    );
  });

  it("use as cover sends that picture as the cover", async () => {
    const sent = mountPage({ images: [picture(1), picture(2)] });
    act(() => byLabel("Next picture")!.click());
    openMenu(byLabel("Picture options for Bath")!);
    act(() => menuItem("Use as cover")!.click());
    await vi.waitFor(() =>
      expect(patches(sent)).toEqual([{ method: "PATCH", url: "/api/places/p-bath", body: { coverImageUrl: picture(2).url } }]),
    );
  });

  it("a hidden picture is shown again from the list of hidden ones", async () => {
    const sent = mountPage({ images: [picture(1)], hiddenImages: [picture(2), picture(3)] });
    openMenu(byLabel("Picture options for Bath")!);
    act(() => menuItem("Hidden pictures (2)")!.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Hidden pictures of Bath");
    const show = [...dialog.querySelectorAll("button")].filter((b) => b.textContent === "Show again");
    expect(show).toHaveLength(2);
    act(() => show[1]!.click());
    await vi.waitFor(() =>
      expect(patches(sent)).toEqual([{ method: "PATCH", url: "/api/places/p-bath", body: { hiddenImageUrls: [picture(2).url] } }]),
    );
  });

  it("without pictures there is no frame, but the menu still offers to look again", async () => {
    const sent = mountPage({ images: [], imagesPending: false });
    expect(container.querySelector('[aria-label="Pictures of Bath"]')).toBeNull();
    openMenu(byLabel("Picture options for Bath")!);
    expect(menuItem("Hide this picture")).toBeUndefined();
    act(() => menuItem("Look for pictures again")!.click());
    await vi.waitFor(() => expect(patches(sent)).toEqual([{ method: "POST", url: "/api/places/p-bath/images/refresh", body: {} }]));
  });
});
