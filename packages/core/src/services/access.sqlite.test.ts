// Trips belong to users (decision 51): every trip-scoped tool refuses a
// non-member with the same not_found as a trip that does not exist, sharing
// is the owner's, and the change log, undo and events know who did what.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createTestServices, type TestServices } from "../testing/index.js";
import { TOOLS } from "../tools/index.js";
import { runTool, type Actor, type ToolDef, type ToolOutcome } from "../tools/types.js";
import { REF_KEYS, refNotFound } from "./access-service.js";
import { AccountService } from "./account-service.js";
import { createPrismaStore } from "../repositories/store.js";
import type { TripRefKind } from "../repositories/types.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

let t: TestServices;
let accounts: AccountService;
let ann: Actor;
let bob: Actor;
let cat: Actor;

const ISSUER = "https://auth.example.com";
const claims = (username: string, displayName: string, groups: string[] = []) => ({
  issuer: ISSUER,
  subject: `sub-${username}`,
  username,
  displayName,
  email: `${username}@example.com`,
  groups,
});

beforeAll(async () => {
  t = await createTestServices();
  accounts = new AccountService(createPrismaStore(t.db.prisma));
  const a = await accounts.signIn(claims("ann", "Ann"));
  const b = await accounts.signIn(claims("bob", "Bob"));
  const c = await accounts.signIn(claims("cat", "Cat"));
  ann = { kind: "person", label: "Ann", userId: a.user.id };
  bob = { kind: "person", label: "Bob", userId: b.user.id };
  cat = { kind: "ai", label: "Cat's client", userId: c.user.id };
}, 60_000);

afterAll(async () => {
  await t?.cleanup();
});

const run = (actor: Actor, name: string, input: unknown): Promise<ToolOutcome> =>
  runTool(TOOLS, name, input, { services: t.services, actor });

async function call(actor: Actor, name: string, input: unknown): Promise<Json> {
  const outcome = await run(actor, name, input);
  if (!outcome.ok) throw new Error(`${name} failed: ${JSON.stringify(outcome.error)}`);
  return outcome.result;
}

const BATH = { placeName: "Bath", lat: 51.38106, lon: -2.35901 };
const YORK = { placeName: "York", lat: 53.95996, lon: -1.08729 };

/** A trip of `owner` with one of everything a tool can point at. */
async function richTrip(owner: Actor, title = "Ann's trip") {
  const { trip } = await call(owner, "create_trip", { title, origin: { name: "Ghent", lat: 51.05434, lon: 3.71742 } });
  const { itinerary } = await call(owner, "create_itinerary", {
    tripId: trip.id,
    name: "A",
    theme: "",
    stops: [
      { ...BATH, nights: 2 },
      { ...YORK, nights: 1 },
    ],
  });
  const { itinerary: other } = await call(owner, "create_itinerary", { tripId: trip.id, name: "B", theme: "", stops: [] });
  const placeId = itinerary.stops[0].placeId;
  const { ideaId } = await call(owner, "add_idea", { placeId, title: "Roman Baths" });
  const { connectionId } = await call(owner, "add_connection", {
    itineraryId: itinerary.id,
    from: { placeId: itinerary.stops[1].placeId },
    to: { placeName: "Hull", lat: 53.74189, lon: -0.27914 },
    mode: "ferry",
    name: "Some ferry",
    durationMinutes: 60,
  });
  const { commentId, changeId } = await call(owner, "add_place_comment", { placeId, text: "Lovely." });
  return {
    tripId: trip.id as string,
    itineraryId: itinerary.id as string,
    otherItineraryId: other.id as string,
    stopId: itinerary.stops[0].id as string,
    connectionId: connectionId as string,
    placeId: placeId as string,
    ideaId: ideaId as string,
    commentId: commentId as string,
    changeId: changeId as string,
  };
}
type Ids = Awaited<ReturnType<typeof richTrip>>;

/** Tools that read or change no particular trip. Anything else must take a trip reference. */
const NOT_TRIP_SCOPED = ["list_trips", "create_trip", "find_place", "list_users"];
/** Id-like input keys that do not point into a trip. */
const NOT_TRIP_REFS = ["userId"];

/**
 * A valid input per trip-scoped tool, pointing at the given trip. A new
 * trip-scoped tool needs an entry here, or the registry test below fails.
 */
const SAMPLES: Record<string, (ids: Ids) => Record<string, unknown>> = {
  get_trip: (i) => ({ tripId: i.tripId }),
  update_brief: (i) => ({ tripId: i.tripId, brief: "Mine now." }),
  list_itineraries: (i) => ({ tripId: i.tripId }),
  create_itinerary: (i) => ({ tripId: i.tripId, name: "X", theme: "", stops: [] }),
  get_itinerary: (i) => ({ itineraryId: i.itineraryId }),
  update_itinerary: (i) => ({ itineraryId: i.itineraryId, name: "Renamed" }),
  copy_itinerary: (i) => ({ itineraryId: i.itineraryId }),
  choose_itinerary: (i) => ({ itineraryId: i.itineraryId }),
  delete_itinerary: (i) => ({ itineraryId: i.otherItineraryId }),
  add_stop: (i) => ({ itineraryId: i.itineraryId, placeId: i.placeId, nights: 1 }),
  update_stop: (i) => ({ stopId: i.stopId, nights: 3 }),
  move_stop: (i) => ({ stopId: i.stopId, position: 1 }),
  remove_stop: (i) => ({ stopId: i.stopId }),
  add_connection: (i) => ({
    itineraryId: i.itineraryId,
    from: { placeId: i.placeId },
    to: { placeName: "Rotterdam", lat: 51.92442, lon: 4.47773 },
    mode: "ferry",
    name: "Mine",
    afterStopId: i.stopId,
  }),
  update_connection: (i) => ({ connectionId: i.connectionId, note: "Mine now." }),
  move_connection: (i) => ({ connectionId: i.connectionId, position: 0 }),
  remove_connection: (i) => ({ connectionId: i.connectionId }),
  list_places: (i) => ({ tripId: i.tripId }),
  create_place: (i) => ({ tripId: i.tripId, name: "Edinburgh", lat: 55.95325, lon: -3.18827 }),
  get_place: (i) => ({ placeId: i.placeId }),
  refresh_place_images: (i) => ({ placeId: i.placeId }),
  update_place: (i) => ({ placeId: i.placeId, stars: 2 }),
  delete_place: (i) => ({ placeId: i.placeId }),
  add_place_comment: (i) => ({ placeId: i.placeId, text: "Mine." }),
  update_place_comment: (i) => ({ commentId: i.commentId, text: "Changed." }),
  remove_place_comment: (i) => ({ commentId: i.commentId }),
  add_idea: (i) => ({ stopId: i.stopId, title: "Pump Room" }),
  update_idea: (i) => ({ ideaId: i.ideaId, note: "Changed." }),
  remove_idea: (i) => ({ ideaId: i.ideaId }),
  list_changes: (i) => ({ tripId: i.tripId }),
  undo_last_change: (i) => ({ tripId: i.tripId, changeId: i.changeId }),
  list_trip_members: (i) => ({ tripId: i.tripId }),
  share_trip: (i) => ({ tripId: i.tripId, username: "cat" }),
  unshare_trip: (i) => ({ tripId: i.tripId, userId: "someone" }),
  leave_trip: (i) => ({ tripId: i.tripId }),
};

/** Every object key anywhere in a zod schema. */
function keysOf(schema: z.ZodTypeAny): string[] {
  const def = schema._def as { typeName: string; innerType?: z.ZodTypeAny; schema?: z.ZodTypeAny; type?: z.ZodTypeAny };
  if (schema instanceof z.ZodObject) {
    return Object.entries(schema.shape as Record<string, z.ZodTypeAny>).flatMap(([k, v]) => [k, ...keysOf(v)]);
  }
  if (schema instanceof z.ZodArray) return keysOf(schema.element as z.ZodTypeAny);
  const inner = def.innerType ?? def.schema ?? (schema instanceof z.ZodEffects ? schema.innerType() : undefined);
  return inner ? keysOf(inner) : [];
}

/** The trip references in a sample input, in the order the access check meets them. */
function refsIn(input: Record<string, unknown>): Array<{ kind: TripRefKind; id: string }> {
  return Object.entries(input).flatMap(([k, v]) => (REF_KEYS[k] && typeof v === "string" ? [{ kind: REF_KEYS[k], id: v }] : []));
}

describe("the access check covers the whole registry", () => {
  it("knows every id-like input key of every tool", () => {
    for (const tool of TOOLS) {
      for (const key of keysOf(tool.input)) {
        if (/Ids?$/.test(key)) {
          expect(REF_KEYS[key] !== undefined || NOT_TRIP_REFS.includes(key), `${tool.name}.${key} is not a known reference`).toBe(true);
        }
      }
    }
  });

  it("has a trip reference in every tool that is not explicitly global, and a sample for it", () => {
    for (const tool of TOOLS) {
      if (NOT_TRIP_SCOPED.includes(tool.name)) continue;
      expect(keysOf(tool.input).some((k) => REF_KEYS[k]), `${tool.name} takes no trip reference`).toBe(true);
      expect(SAMPLES[tool.name], `add a sample input for ${tool.name} to SAMPLES`).toBeTypeOf("function");
    }
  });

  it("answers a non-member not_found from every trip-scoped tool, exactly as for an id that does not exist, and changes nothing", async () => {
    const ids = await richTrip(ann);
    const before = await call(ann, "list_changes", { tripId: ids.tripId, limit: 100 });
    const scoped: ToolDef[] = TOOLS.filter((tool) => !NOT_TRIP_SCOPED.includes(tool.name));
    expect(scoped.length).toBeGreaterThanOrEqual(30);

    for (const tool of scoped) {
      const input = SAMPLES[tool.name]!(ids);
      const outcome = await run(bob, tool.name, input);
      expect(outcome.ok, `${tool.name} let a non-member in`).toBe(false);
      if (outcome.ok) continue;
      expect(outcome.error.code, tool.name).toBe("not_found");
      const first = refsIn(input)[0]!;
      expect(outcome.error.message, tool.name).toBe(refNotFound(first.kind, first.id).message);

      // An id that does not exist reads the same.
      const missing = Object.fromEntries(Object.entries(input).map(([k, v]) => [k, REF_KEYS[k] ? `${v}-gone` : v]));
      const gone = await run(bob, tool.name, missing);
      expect(gone.ok).toBe(false);
      if (!gone.ok) {
        expect(gone.error.code).toBe("not_found");
        const ref = refsIn(missing)[0]!;
        expect(gone.error.message).toBe(refNotFound(ref.kind, ref.id).message);
      }
    }

    const after = await call(ann, "list_changes", { tripId: ids.tripId, limit: 100 });
    expect(after.changes).toEqual(before.changes);
  });

  it("checks references nested in a tool's input too", async () => {
    const mine = await richTrip(bob, "Bob's trip");
    const theirs = await richTrip(ann);
    const outcome = await run(bob, "create_itinerary", {
      tripId: mine.tripId,
      name: "Sneaky",
      theme: "",
      stops: [{ copyFromStopId: theirs.stopId, nights: 1 }],
    });
    expect(outcome).toMatchObject({ ok: false, error: { code: "not_found", message: refNotFound("stop", theirs.stopId).message } });
    const moved = await run(bob, "move_stop", { stopId: mine.stopId, toItineraryId: theirs.itineraryId, position: 0 });
    expect(moved).toMatchObject({ ok: false, error: { code: "not_found" } });
    // A connection's ends and the stop it goes next to are checked too.
    const port = await run(bob, "add_connection", {
      itineraryId: mine.itineraryId,
      from: { placeId: theirs.placeId },
      to: { placeName: "Rotterdam", lat: 51.92442, lon: 4.47773 },
      mode: "ferry",
      name: "Sneaky",
    });
    expect(port).toMatchObject({ ok: false, error: { code: "not_found", message: refNotFound("place", theirs.placeId).message } });
    const beside = await run(bob, "move_connection", { connectionId: mine.connectionId, afterStopId: theirs.stopId });
    expect(beside).toMatchObject({ ok: false, error: { code: "not_found", message: refNotFound("stop", theirs.stopId).message } });
  });

  it("lets a member use every trip-scoped tool", async () => {
    const ids = await richTrip(ann);
    await call(ann, "share_trip", { tripId: ids.tripId, username: "bob" });
    for (const name of ["get_trip", "update_brief", "get_itinerary", "update_stop", "update_place", "add_idea", "list_changes"]) {
      const outcome = await run(bob, name, SAMPLES[name]!(ids));
      expect(outcome.ok, `${name}: ${JSON.stringify(outcome)}`).toBe(true);
    }
  });
});

describe("trips per user", () => {
  it("list_trips shows only the caller's trips, with their role and the members", async () => {
    const { trip } = await call(cat, "create_trip", { title: "Cat only" });
    const catTrips = (await call(cat, "list_trips", {})).trips;
    expect(catTrips.map((x: Json) => x.id)).toContain(trip.id);
    expect(catTrips.find((x: Json) => x.id === trip.id)).toMatchObject({
      role: "owner",
      members: [{ userId: cat.userId, username: "cat", displayName: "Cat", role: "owner" }],
    });
    const annTrips = (await call(ann, "list_trips", {})).trips;
    expect(annTrips.map((x: Json) => x.id)).not.toContain(trip.id);
    expect(annTrips.every((x: Json) => x.members.some((m: Json) => m.userId === ann.userId))).toBe(true);
  });

  it("create_trip makes the caller the owner; get_trip says so", async () => {
    const created = await call(ann, "create_trip", { title: "Owned" });
    expect(created.trip).toMatchObject({ role: "owner", members: [{ username: "ann", role: "owner" }] });
    const read = await call(ann, "get_trip", { tripId: created.trip.id });
    expect(read).toMatchObject({ role: "owner", members: [{ username: "ann" }] });
  });

  it("single-user mode (no user) sees every trip, owned or not, with role null", async () => {
    const { trip } = await call(ann, "create_trip", { title: "Visible to everyone in single-user mode" });
    const everyone: Actor = { kind: "person", label: "Someone" };
    const all = (await call(everyone, "list_trips", {})).trips;
    expect(all.find((x: Json) => x.id === trip.id)).toMatchObject({ role: null });
    expect((await call(everyone, "get_trip", { tripId: trip.id })).title).toBe("Visible to everyone in single-user mode");
  });
});

describe("sharing", () => {
  it("is the owner's: share, members edit, unshare, leave", async () => {
    const ids = await richTrip(ann);
    const shared = await call(ann, "share_trip", { tripId: ids.tripId, username: "bob" });
    expect(shared.members.map((m: Json) => [m.username, m.role])).toEqual([
      ["ann", "owner"],
      ["bob", "member"],
    ]);
    expect(typeof shared.changeId).toBe("string");

    // Bob sees it, as a member, and can change everything in it.
    expect((await call(bob, "list_trips", {})).trips.find((x: Json) => x.id === ids.tripId)).toMatchObject({ role: "member" });
    await call(bob, "update_brief", { tripId: ids.tripId, brief: "Bob was here." });
    expect((await call(bob, "list_trip_members", { tripId: ids.tripId })).members).toHaveLength(2);

    // But not change who it is shared with.
    expect(await run(bob, "share_trip", { tripId: ids.tripId, username: "cat" })).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(await run(bob, "unshare_trip", { tripId: ids.tripId, userId: ann.userId })).toMatchObject({ ok: false, error: { code: "forbidden" } });

    // The owner cannot be removed, nor leave; sharing twice is a conflict.
    expect(await run(ann, "unshare_trip", { tripId: ids.tripId, userId: ann.userId })).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(await run(ann, "leave_trip", { tripId: ids.tripId })).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(await run(ann, "share_trip", { tripId: ids.tripId, username: "bob" })).toMatchObject({ ok: false, error: { code: "conflict" } });

    // Someone who never signed in: a clear not_found.
    const nobody = await run(ann, "share_trip", { tripId: ids.tripId, username: "dora" });
    expect(nobody).toMatchObject({ ok: false, error: { code: "not_found" } });
    if (!nobody.ok) expect(nobody.error.message).toMatch(/has signed in yet/);

    // Unshared: Bob gets not_found again.
    await call(ann, "unshare_trip", { tripId: ids.tripId, userId: bob.userId });
    expect(await run(bob, "get_trip", { tripId: ids.tripId })).toMatchObject({ ok: false, error: { code: "not_found" } });

    // Leaving.
    await call(ann, "share_trip", { tripId: ids.tripId, username: "cat" });
    const left = await call(cat, "leave_trip", { tripId: ids.tripId });
    expect(left.members.map((m: Json) => m.username)).toEqual(["ann"]);
    expect(await run(cat, "get_trip", { tripId: ids.tripId })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("list_users gives ids, usernames and names, never emails", async () => {
    const { users } = await call(bob, "list_users", {});
    expect(users.map((u: Json) => u.username)).toEqual(["ann", "bob", "cat"]);
    for (const u of users) expect(Object.keys(u).sort()).toEqual(["displayName", "id", "username"]);
  });

  it("needs sign-in: in single-user mode sharing is unavailable", async () => {
    const everyone: Actor = { kind: "person", label: "Someone" };
    const { trip } = await call(everyone, "create_trip", { title: "Nobody's" });
    expect(await run(everyone, "share_trip", { tripId: trip.id, username: "ann" })).toMatchObject({
      ok: false,
      error: { code: "unavailable" },
    });
  });
});

describe("the change log, undo and events with users", () => {
  it("records the user behind a change, walks undo past sharing, and refuses to undo a sharing change", async () => {
    const ids = await richTrip(ann);
    await call(ann, "share_trip", { tripId: ids.tripId, username: "bob" });
    const brief = await call(bob, "update_brief", { tripId: ids.tripId, brief: "Changed by Bob." });
    const shareAgain = await call(ann, "share_trip", { tripId: ids.tripId, username: "cat" });

    const { changes } = await call(ann, "list_changes", { tripId: ids.tripId, limit: 3 });
    expect(changes[0]).toMatchObject({ action: "share_trip", actor: { kind: "person", label: "Ann", userId: ann.userId } });
    expect(changes[1]).toMatchObject({ id: brief.changeId, actor: { label: "Bob", userId: bob.userId } });

    // The newest live change is the share with Cat; undo walks past it to Bob's brief.
    const undone = await call(ann, "undo_last_change", { tripId: ids.tripId });
    expect(undone.undone.id).toBe(brief.changeId);
    expect((await call(ann, "get_trip", { tripId: ids.tripId })).brief).toBe("");
    // Cat still has access: sharing was not undone.
    expect((await call(cat, "get_trip", { tripId: ids.tripId })).id).toBe(ids.tripId);

    expect(await run(ann, "undo_last_change", { tripId: ids.tripId, changeId: shareAgain.changeId })).toMatchObject({
      ok: false,
      error: { code: "conflict" },
    });
  });

  it("tells live streams whose access a sharing change granted or revoked", async () => {
    const ids = await richTrip(ann);
    const from = t.emitted.length;
    await call(ann, "share_trip", { tripId: ids.tripId, username: "bob" });
    await call(bob, "update_place", { placeId: ids.placeId, starred: true });
    await call(ann, "unshare_trip", { tripId: ids.tripId, userId: bob.userId });
    const events = t.emitted.slice(from);
    expect(events.map((e) => [e.action, e.access ?? null])).toEqual([
      ["share_trip", { userId: bob.userId, change: "granted" }],
      ["update_place", null],
      ["unshare_trip", { userId: bob.userId, change: "revoked" }],
    ]);
    expect(events[1]!.actor).toEqual(bob);
  });
});

describe("accounts", () => {
  it("adopts ownerless trips at the first sign-in only, and makes the first user admin without a group", async () => {
    const fresh = await createTestServices();
    try {
      const store = createPrismaStore(fresh.db.prisma);
      const acc = new AccountService(store);
      const everyone: Actor = { kind: "person", label: "Before users" };
      const ctx = { services: fresh.services, actor: everyone };
      const old1 = await runTool(TOOLS, "create_trip", { title: "Old one" }, ctx);
      const old2 = await runTool(TOOLS, "create_trip", { title: "Old two" }, ctx);
      const tripIds = [old1, old2].map((o) => (o.ok ? (o.result as Json).trip.id : null));

      const first = await acc.signIn(claims("ann", "Ann"));
      expect(first.user.isAdmin).toBe(true);
      expect(first.adoptedTripIds.sort()).toEqual([...tripIds].sort());

      const second = await acc.signIn(claims("bob", "Bob"));
      expect(second.user.isAdmin).toBe(false);
      expect(second.adoptedTripIds).toEqual([]);

      const annActor: Actor = { kind: "person", label: "Ann", userId: first.user.id };
      const bobActor: Actor = { kind: "person", label: "Bob", userId: second.user.id };
      const annTrips = await runTool(TOOLS, "list_trips", {}, { services: fresh.services, actor: annActor });
      expect(annTrips.ok && (annTrips.result as Json).trips.map((x: Json) => [x.title, x.role])).toEqual(
        expect.arrayContaining([
          ["Old one", "owner"],
          ["Old two", "owner"],
        ]),
      );
      const bobTrips = await runTool(TOOLS, "list_trips", {}, { services: fresh.services, actor: bobActor });
      expect(bobTrips.ok && (bobTrips.result as Json).trips).toEqual([]);

      // Signing in again changes nothing, and keeps the admin flag.
      const again = await acc.signIn({ ...claims("ann", "Ann Smith") });
      expect(again).toMatchObject({ adoptedTripIds: [], user: { isAdmin: true, displayName: "Ann Smith" } });
    } finally {
      await fresh.cleanup();
    }
  });

  it("decides admin from OIDC_ADMIN_GROUP at every sign-in when it is set", async () => {
    const fresh = await createTestServices();
    try {
      const acc = new AccountService(createPrismaStore(fresh.db.prisma));
      const opts = { adminGroup: "trip-admins" };
      // The first user is not admin just for being first when a group is set.
      expect((await acc.signIn(claims("ann", "Ann"), opts)).user.isAdmin).toBe(false);
      expect((await acc.signIn(claims("bob", "Bob", ["trip-admins"]), opts)).user.isAdmin).toBe(true);
      // Out of the group in lldap: no longer admin at the next sign-in.
      expect((await acc.signIn(claims("bob", "Bob", ["family"]), opts)).user.isAdmin).toBe(false);
      expect((await acc.signIn(claims("ann", "Ann", ["trip-admins"]), opts)).user.isAdmin).toBe(true);
    } finally {
      await fresh.cleanup();
    }
  });

  it("refuses a username another account already has", async () => {
    await expect(accounts.signIn({ ...claims("ann", "Other Ann"), subject: "someone-else" })).rejects.toMatchObject({
      code: "username_taken",
    });
  });

  it("keeps sessions for 30 days after last use, sliding, and forgets them on logout", async () => {
    let now = new Date("2027-01-01T00:00:00Z");
    const acc = new AccountService(createPrismaStore(t.db.prisma), () => now);
    const { cookie, expiresAt } = await acc.createSession(ann.userId!);
    expect(expiresAt.toISOString()).toBe("2027-01-31T00:00:00.000Z");
    expect((await acc.resolveSession(cookie))?.user.username).toBe("ann");
    expect(await acc.resolveSession("not-a-session")).toBeNull();

    // Used after 20 days: it now runs until 30 days from then.
    now = new Date("2027-01-21T00:00:00Z");
    expect((await acc.resolveSession(cookie))?.expiresAt.toISOString()).toBe("2027-02-20T00:00:00.000Z");
    // Not used for 30 days: gone.
    now = new Date("2027-02-20T00:00:01Z");
    expect(await acc.resolveSession(cookie)).toBeNull();

    const second = await acc.createSession(ann.userId!);
    await acc.deleteSession(second.cookie);
    expect(await acc.resolveSession(second.cookie)).toBeNull();
  });

  it("makes personal tokens that are shown once, stored hashed, noted when used, and revocable", async () => {
    let now = new Date("2027-03-01T12:00:00Z");
    const acc = new AccountService(createPrismaStore(t.db.prisma), () => now);
    const { token, secret } = await acc.createToken(bob.userId!, "Claude Desktop");
    expect(secret).toMatch(/^tab_[A-Za-z0-9_-]{43}$/);
    expect(token).toMatchObject({ name: "Claude Desktop", lastUsedAt: null });
    const row = await t.db.prisma.accessToken.findUniqueOrThrow({ where: { id: token.id } });
    expect(row.tokenHash).not.toContain(secret.slice(4));

    expect((await acc.resolveToken(secret))?.username).toBe("bob");
    expect((await acc.listTokens(bob.userId!))[0]!.lastUsedAt).toBe("2027-03-01T12:00:00.000Z");
    now = new Date("2027-03-01T12:00:30Z");
    await acc.resolveToken(secret);
    expect((await acc.listTokens(bob.userId!))[0]!.lastUsedAt).toBe("2027-03-01T12:00:00.000Z");
    now = new Date("2027-03-01T12:01:01Z");
    await acc.resolveToken(secret);
    expect((await acc.listTokens(bob.userId!))[0]!.lastUsedAt).toBe("2027-03-01T12:01:01.000Z");

    expect(await acc.resolveToken("tab_wrong")).toBeNull();
    expect(await acc.revokeToken(ann.userId!, token.id)).toBe(false);
    expect(await acc.revokeToken(bob.userId!, token.id)).toBe(true);
    expect(await acc.resolveToken(secret)).toBeNull();
  });
});
