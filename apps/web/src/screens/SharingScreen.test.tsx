// @vitest-environment happy-dom
// The Sharing page (decision 52): the owner adds and removes people, after a
// question that says what happens; a member reads the list and can leave;
// the server's refusals show in its own words; and nothing of it shows in
// single-user mode.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient } from "@/lib/query-client";
import { queryKeys } from "@/lib/queries/keys";
import { resetAccess } from "@/lib/access";
import { authStore } from "@/lib/stores/auth";
import { toast } from "@/lib/stores/toast";
import { trip } from "@/lib/testing/fixtures";
import { fakeFetch, json, type SentRequest } from "@/lib/testing/fake-fetch";
import type { MemberCompact, TripDetail } from "@/lib/types";
import { SharingScreen } from "./SharingScreen";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ann: MemberCompact = { userId: "u-ann", username: "ann", displayName: "Ann", role: "owner" };
const bob: MemberCompact = { userId: "u-bob", username: "bob", displayName: "Bob", role: "member" };
const users = [
  { id: "u-ann", username: "ann", displayName: "Ann" },
  { id: "u-bob", username: "bob", displayName: "Bob" },
];
const auth = authStore as unknown as { setState(s: object): void };

let container: HTMLDivElement;
let root: Root;
let sent: SentRequest[];
let current: TripDetail;
let answer: (req: SentRequest) => Response | null;
beforeEach(() => {
  resetAccess();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  answer = () => null;
  sent = fakeFetch((req) => {
    const own = answer(req);
    if (own) return own;
    if (req.url === "/api/trips/t1") return json(200, current);
    if (req.url === "/api/users") return json(200, { users });
    if (req.url === "/api/trips") return json(200, { trips: [] });
    if (req.url === "/api/trips/t1/members" && req.method === "POST") {
      current = { ...current, members: [ann, bob] };
      return json(200, { changeId: "c1", tripId: "t1", members: current.members });
    }
    if (req.url === "/api/trips/t1/members/u-bob" && req.method === "DELETE") {
      current = { ...current, members: [ann] };
      return json(200, { changeId: "c2", tripId: "t1", members: current.members });
    }
    if (req.url === "/api/trips/t1/leave") return json(200, { changeId: "c3", tripId: "t1", members: [ann] });
    return json(404, {});
  }).sent;
  for (const t of toast.state.items) toast.dismiss(t.id);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  auth.setState({ mode: "single-user", user: null });
  vi.unstubAllGlobals();
  for (const t of toast.state.items) toast.dismiss(t.id);
});

/** Where the app is, with the notice it carries, for the test to read. */
function Where() {
  const location = useLocation();
  return <output id="where">{`${location.pathname}|${String((location.state as { notice?: string } | null)?.notice ?? "")}`}</output>;
}
const where = () => container.querySelector("#where")!.textContent;

async function mount(me: MemberCompact | null, detail: TripDetail) {
  auth.setState(
    me
      ? { mode: "oidc", user: { id: me.userId, username: me.username, displayName: me.displayName, email: null, isAdmin: false } }
      : { mode: "single-user", user: null },
  );
  current = detail;
  const client = createQueryClient();
  client.setQueryData(queryKeys.tripDetail("t1"), detail);
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/trips/t1/route/sharing"]}>
          <Routes>
            <Route path="/trips/:tripId/route/sharing" element={<SharingScreen />} />
            <Route path="/trips" element={<p>The trips</p>} />
          </Routes>
          <Where />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  await settle();
}

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
const button = (label: string, within: ParentNode = container) =>
  [...within.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === label || b.textContent === label);
const dialog = () => document.querySelector('[role="alertdialog"]');
const rows = (list: string) => [...container.querySelectorAll(`ul[aria-label="${list}"] > li`)].map((li) => li.textContent);

describe("the Sharing page, as the owner", () => {
  it("lists the members and offers the people not yet in it; explains when there is nobody to pick", async () => {
    await mount(ann, trip({ role: "owner", members: [ann] }));
    expect(rows("Shared with")).toEqual(["Annann · owner · you"]);
    expect(container.textContent).toContain("Only you can see this trip.");
    expect(rows("People to share with")).toEqual(["BobbobShare"]);

    act(() => root.unmount());
    root = createRoot(container);
    await mount(ann, trip({ role: "owner", members: [ann, bob] }));
    expect(container.querySelector('ul[aria-label="People to share with"]')).toBeNull();
    expect(container.textContent).toContain("Someone has to sign in to this app once before a trip can be shared with them.");
  });

  it("shares with a person picked from the list", async () => {
    await mount(ann, trip({ role: "owner", members: [ann] }));
    await act(async () => button("Share with Bob")!.click());
    await settle();
    expect(sent.find((r) => r.method === "POST")).toMatchObject({ url: "/api/trips/t1/members", body: { username: "bob" } });
    expect(rows("Shared with")).toEqual(["Annann · owner · you", "BobbobRemove"]);
    expect(toast.state.items.map((t) => t.message)).toContain("Shared with Bob");
  });

  it("asks before removing someone, and says it cannot be undone", async () => {
    await mount(ann, trip({ title: "UK road trip", role: "owner", members: [ann, bob] }));
    act(() => button("Stop sharing with Bob")!.click());
    expect(dialog()!.textContent).toContain('Bob will no longer see or change "UK road trip"');
    expect(dialog()!.textContent).toContain("This cannot be undone");
    expect(sent.some((r) => r.method === "DELETE")).toBe(false);
    await act(async () => button("Stop sharing", dialog()!)!.click());
    await settle();
    expect(sent.find((r) => r.method === "DELETE")!.url).toBe("/api/trips/t1/members/u-bob");
    expect(rows("Shared with")).toEqual(["Annann · owner · you"]);
  });

  it("shows the server's refusal in its own words, not as a toast", async () => {
    answer = (req) =>
      req.method === "POST"
        ? json(404, { error: { code: "not_found", message: 'Nobody with the username "bob" has signed in yet.' } })
        : null;
    await mount(ann, trip({ role: "owner", members: [ann] }));
    await act(async () => button("Share with Bob")!.click());
    await settle();
    expect(container.querySelector('[role="alert"]')!.textContent).toBe('Nobody with the username "bob" has signed in yet.');
    expect(toast.state.items.filter((t) => t.kind === "error")).toEqual([]);
  });
});

describe("the Sharing page, as a member", () => {
  it("reads the list, with no way to change it", async () => {
    await mount(bob, trip({ role: "member", members: [ann, bob] }));
    expect(rows("Shared with")).toEqual(["Annann · owner", "Bobbob · you"]);
    expect(container.textContent).toContain("Ann owns this trip.");
    expect(button("Stop sharing with Bob")).toBeUndefined();
    expect(container.querySelector('ul[aria-label="People to share with"]')).toBeNull();
    expect(sent.some((r) => r.url === "/api/users")).toBe(false);
  });

  it("leaves after asking, and lands on the trips with a sentence", async () => {
    await mount(bob, trip({ title: "UK road trip", role: "member", members: [ann, bob] }));
    act(() => button("Leave this trip")!.click());
    expect(dialog()!.textContent).toContain("only Ann can share it with you again");
    await act(async () => button("Leave", dialog()!)!.click());
    await settle();
    expect(sent.find((r) => r.url === "/api/trips/t1/leave")).toMatchObject({ method: "POST" });
    expect(where()).toBe('/trips|You left "UK road trip".');
  });

  it("shows a refusal from the server plainly", async () => {
    answer = (req) =>
      req.url === "/api/trips/t1/leave"
        ? json(409, { error: { code: "conflict", message: "The owner cannot leave their own trip." } })
        : null;
    await mount(bob, trip({ role: "member", members: [ann, bob] }));
    act(() => button("Leave this trip")!.click());
    await act(async () => button("Leave", dialog()!)!.click());
    await settle();
    expect(container.querySelector('[role="alert"]')!.textContent).toBe("The owner cannot leave their own trip.");
    expect(where()!.startsWith("/trips/t1/route/sharing")).toBe(true);
  });
});

it("in single-user mode says there is no sharing, and asks the server nothing about it", async () => {
  await mount(null, trip());
  expect(container.textContent).toContain("This server runs without sign-in");
  expect(sent.some((r) => r.url.includes("members") || r.url === "/api/users")).toBe(false);
});
