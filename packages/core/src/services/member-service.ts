// Sharing a trip (decision 51): the creator owns it and decides who else
// can see it; everyone it is shared with can change everything in it. Only
// the owner shares and unshares; a member can leave. Every change to the
// members goes through the change log (so it shows in the change list and
// reaches live streams) but is not undone (see SHARING_ACTIONS).
import type { Repositories, Store, TripRole, UserRecord } from "../repositories/types.js";
import { ToolError, type Actor } from "../tools/types.js";
import { refNotFound } from "./access-service.js";
import type { ChangeLog } from "./change-log.js";
import { memberCompact, type MemberCompact } from "./trip-service.js";

/** A user as the share picker sees them: never an email. */
export interface UserListItem {
  id: string;
  username: string;
  displayName: string;
}

export interface MembersResult {
  tripId: string;
  members: MemberCompact[];
}

export interface SharingResult extends MembersResult {
  changeId: string;
}

const SINGLE_USER =
  "Sharing needs sign-in: this server runs in single-user mode, where everyone with the access token sees every trip.";

export class MemberService {
  constructor(
    private readonly store: Store,
    private readonly changeLog: ChangeLog,
  ) {}

  /** Who the trip is shared with, owner first. Any member may ask. */
  async list(tripId: string): Promise<MembersResult> {
    if ((await this.store.members.tripOf("trip", tripId)) === null) throw refNotFound("trip", tripId);
    return { tripId, members: (await this.store.members.listByTrip(tripId)).map(memberCompact) };
  }

  /** Everyone who has signed in at least once, for the share picker. */
  async listUsers(): Promise<{ users: UserListItem[] }> {
    return { users: (await this.store.users.list()).map((u) => ({ id: u.id, username: u.username, displayName: u.displayName })) };
  }

  /** Owner only: shares the trip with a user who has signed in before. */
  async share(actor: Actor, tripId: string, username: string): Promise<SharingResult> {
    const ownerId = await this.requireOwner(actor, tripId, "share it");
    const name = username.trim();
    const user = await this.store.users.findByUsername(name);
    if (!user) {
      throw new ToolError(
        "not_found",
        `Nobody with the username "${name}" has signed in yet. A trip can only be shared with someone who has signed in to this app once; ask them to sign in, then try again.`,
        { username: name },
      );
    }
    if (user.id === ownerId) throw new ToolError("conflict", "You own this trip already.");
    if (await this.store.members.find(tripId, user.id)) {
      throw new ToolError("conflict", `The trip is already shared with ${label(user)}.`);
    }
    return this.change(actor, tripId, "share_trip", async (repos) => {
      await repos.members.add(tripId, user.id, "member");
      return { summary: `Shared the trip with ${label(user)}`, access: { userId: user.id, change: "granted" as const } };
    });
  }

  /** Owner only: stops sharing the trip with a member. The owner cannot be removed. */
  async unshare(actor: Actor, tripId: string, userId: string): Promise<SharingResult> {
    const ownerId = await this.requireOwner(actor, tripId, "change who it is shared with");
    if (userId === ownerId) {
      throw new ToolError("conflict", "The owner cannot be removed from their own trip.");
    }
    const member = await this.store.members.find(tripId, userId);
    if (!member) throw new ToolError("not_found", `The trip is not shared with a user with id "${userId}". Use list_trip_members to see who it is shared with.`);
    return this.change(actor, tripId, "unshare_trip", async (repos) => {
      await repos.members.remove(tripId, userId);
      return {
        summary: `Stopped sharing the trip with ${member.displayName} (${member.username})`,
        access: { userId, change: "revoked" as const },
      };
    });
  }

  /** A member removes themselves; the owner cannot leave their own trip. */
  async leave(actor: Actor, tripId: string): Promise<SharingResult> {
    const role = await this.roleOf(actor, tripId);
    if (role === "owner") {
      throw new ToolError("conflict", "The owner cannot leave their own trip.");
    }
    const userId = actor.userId!;
    return this.change(actor, tripId, "leave_trip", async (repos) => {
      await repos.members.remove(tripId, userId);
      return { summary: `${actor.label} left the trip`, access: { userId, change: "revoked" as const } };
    });
  }

  private async change(
    actor: Actor,
    tripId: string,
    action: string,
    work: (repos: Repositories) => Promise<{
      summary: string;
      access: { userId: string; change: "granted" | "revoked" };
    }>,
  ): Promise<SharingResult> {
    const { change } = await this.changeLog.record(actor, action, async ({ repos, scope }) => {
      await scope.members(tripId);
      const { summary, access } = await work(repos);
      return { value: null, summary, access };
    });
    return { changeId: change.id, ...(await this.listUnchecked(tripId)) };
  }

  private async listUnchecked(tripId: string): Promise<MembersResult> {
    return { tripId, members: (await this.store.members.listByTrip(tripId)).map(memberCompact) };
  }

  /** The actor's role; sharing needs a signed-in user. */
  private async roleOf(actor: Actor, tripId: string): Promise<TripRole> {
    if (!actor.userId) throw new ToolError("unavailable", SINGLE_USER);
    const member = await this.store.members.find(tripId, actor.userId);
    // runTool has checked membership already; this guards direct callers.
    if (!member) throw refNotFound("trip", tripId);
    return member.role;
  }

  /** The owner's user id, or forbidden for a member. */
  private async requireOwner(actor: Actor, tripId: string, what: string): Promise<string> {
    if ((await this.roleOf(actor, tripId)) !== "owner") {
      throw new ToolError("forbidden", `Only the trip's owner can ${what}.`);
    }
    return actor.userId!;
  }
}

const label = (u: UserRecord) => `${u.displayName} (${u.username})`;
