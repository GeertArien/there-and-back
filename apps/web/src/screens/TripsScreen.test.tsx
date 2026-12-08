// @vitest-environment happy-dom
// The trips list: a quiet line for a shared trip, none for a private one or
// in single-user mode, and the sentence the app came here with.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient } from "@/lib/query-client";
import { queryKeys } from "@/lib/queries/keys";
import type { MemberCompact, TripListItem } from "@/lib/types";
import { TripsScreen } from "./TripsScreen";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ann: MemberCompact = { userId: "u-ann", username: "ann", displayName: "Ann", role: "owner" };
const bob: MemberCompact = { userId: "u-bob", username: "bob", displayName: "Bob", role: "member" };
const item = (extra: Partial<TripListItem>): TripListItem => ({
  id: "t1",
  title: "UK road trip",
  startDate: null,
  originName: null,
  totalNights: null,
  updatedAt: "2026-12-01T10:00:00.000Z",
  cover: [],
  role: null,
  members: [],
  ...extra,
});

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

function mount(trips: TripListItem[], state?: unknown) {
  const client = createQueryClient();
  client.setQueryData(queryKeys.trips, trips);
  client.setQueryDefaults(queryKeys.trips, { staleTime: Infinity });
  act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[{ pathname: "/trips", state }]}>
          <TripsScreen />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
}

const rows = () => [...container.querySelectorAll('ul[aria-label="Trips"] > li')].map((li) => li.textContent);

describe("the trips list", () => {
  it("says who a trip is shared with, from either side, and nothing for a private one", () => {
    mount([
      item({ id: "t1", title: "Mine, shared", role: "owner", members: [ann, bob] }),
      item({ id: "t2", title: "Ann's", role: "member", members: [ann, bob] }),
      item({ id: "t3", title: "Mine alone", role: "owner", members: [ann] }),
    ]);
    expect(rows()).toEqual([
      "Mine, sharedNothing planned yetShared with Bob",
      "Ann'sNothing planned yetShared by Ann",
      "Mine aloneNothing planned yet",
    ]);
  });

  it("in single-user mode shows the trips as before", () => {
    mount([item({})]);
    expect(rows()).toEqual(["UK road tripNothing planned yet"]);
    expect(container.querySelector('[role="status"]')).toBeNull();
  });

  it("shows a band of the trip's pictures, up to four; a trip without pictures looks as before", () => {
    const cover = [1, 2, 3, 4].map((n) => ({
      url: `https://x/l${n}.jpg`,
      thumbUrl: `https://x/t${n}.jpg`,
      width: 1280,
      height: 853,
      credit: "Ann",
      license: "CC BY 4.0",
      sourcePageUrl: `https://x/p${n}`,
      placeId: `p${n}`,
      placeName: `Place ${n}`,
    }));
    mount([item({ id: "t1", cover }), item({ id: "t2", title: "Bare" })]);
    const [pictured, bare] = [...container.querySelectorAll('ul[aria-label="Trips"] > li')];
    const imgs = [...pictured!.querySelectorAll("img")];
    expect(imgs.map((i) => i.getAttribute("src"))).toEqual(["https://x/t1.jpg", "https://x/t2.jpg", "https://x/t3.jpg", "https://x/t4.jpg"]);
    expect(imgs.map((i) => i.getAttribute("alt"))).toEqual(["Place 1", "Place 2", "Place 3", "Place 4"]);
    expect(bare!.querySelector("img")).toBeNull();
    expect(rows()).toEqual(["UK road tripNothing planned yet", "BareNothing planned yet"]);
  });

  it("shows the sentence it was sent here with", () => {
    mount([], { notice: 'Ann stopped sharing "UK road trip" with you.' });
    expect(container.querySelector('[role="status"]')!.textContent).toBe('Ann stopped sharing "UK road trip" with you.');
  });
});
