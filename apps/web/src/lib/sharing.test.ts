import { describe, expect, it } from "vitest";
import { grantedNotice, namesList, revokedNotice, sharingLine } from "./sharing";
import type { MemberCompact } from "./types";

const ann: MemberCompact = { userId: "u-ann", username: "ann", displayName: "Ann", role: "owner" };
const bob: MemberCompact = { userId: "u-bob", username: "bob", displayName: "Bob", role: "member" };
const cleo: MemberCompact = { userId: "u-cleo", username: "cleo", displayName: "Cleo", role: "member" };

describe("who a trip is shared with, in a sentence", () => {
  it("lists names the way one says them", () => {
    expect(namesList([])).toBe("");
    expect(namesList(["Bob"])).toBe("Bob");
    expect(namesList(["Bob", "Cleo"])).toBe("Bob and Cleo");
    expect(namesList(["Bob", "Cleo", "Dan"])).toBe("Bob, Cleo and Dan");
  });

  it("says nothing for a private trip, and nothing at all in single-user mode", () => {
    expect(sharingLine({ role: "owner", members: [ann] })).toBeNull();
    expect(sharingLine({ role: null, members: [] })).toBeNull();
  });

  it("tells the owner whom it is shared with, and a member whose it is", () => {
    expect(sharingLine({ role: "owner", members: [ann, bob] })).toBe("Shared with Bob");
    expect(sharingLine({ role: "owner", members: [ann, bob, cleo] })).toBe("Shared with Bob and Cleo");
    expect(sharingLine({ role: "member", members: [ann, bob, cleo] })).toBe("Shared by Ann");
  });
});

describe("the notices when a trip comes or goes", () => {
  it("names the owner when the change's summary says it was unshared", () => {
    expect(revokedNotice({ title: "UK road trip", ownerName: "Ann" }, "Stopped sharing the trip with Bob (bob)")).toBe(
      'Ann stopped sharing "UK road trip" with you.',
    );
  });

  it("does not guess who did it without the summary", () => {
    expect(revokedNotice({ title: "UK road trip", ownerName: "Ann" })).toBe('"UK road trip" is no longer shared with you.');
    expect(revokedNotice({}, "Stopped sharing the trip with Bob (bob)")).toBe("A trip is no longer shared with you.");
  });

  it("says I left when I did (through the assistant, say)", () => {
    expect(revokedNotice({ title: "UK road trip", ownerName: "Ann" }, "Bob left the trip")).toBe('You left "UK road trip".');
  });

  it("says whose trip was shared with me, as far as it is known", () => {
    expect(grantedNotice({ title: "UK road trip", ownerName: "Ann" })).toBe('Ann shared "UK road trip" with you.');
    expect(grantedNotice({ title: "UK road trip" })).toBe('"UK road trip" is now shared with you.');
    expect(grantedNotice({})).toBe("A trip was shared with you.");
  });
});
