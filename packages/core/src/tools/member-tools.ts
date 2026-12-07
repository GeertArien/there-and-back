import { z } from "zod";
import { defineTool } from "./define.js";
import { id } from "./schemas.js";

// Sharing a trip (decision 51). A trip is private to its owner until shared;
// everyone it is shared with can change everything in it. Like every tool
// with a tripId, runTool has already checked that the caller is a member.
export const memberTools = [
  defineTool({
    name: "list_trip_members",
    title: "List who a trip is shared with",
    description:
      "Lists the people a trip is shared with: userId, username, displayName and role (owner or member), the owner first. Any member may call it.",
    input: z.object({ tripId: id("trip") }),
    mutates: false,
    rest: { method: "GET", path: "/trips/:tripId/members" },
    run: ({ services }, { tripId }) => services.members.list(tripId),
  }),

  defineTool({
    name: "share_trip",
    title: "Share a trip",
    description:
      "Shares the trip with another user, by username (see list_users); they can then see and change everything in it. Only the trip's owner can share it (forbidden otherwise). The user must have signed in to this app at least once. Returns the changeId and the members. Sharing is not undone with undo_last_change; use unshare_trip.",
    input: z.object({
      tripId: id("trip"),
      username: z.string().trim().min(1).describe("Their username, as list_users shows it."),
    }),
    mutates: true,
    rest: { method: "POST", path: "/trips/:tripId/members" },
    run: ({ services, actor }, { tripId, username }) => services.members.share(actor, tripId, username),
  }),

  defineTool({
    name: "unshare_trip",
    title: "Stop sharing a trip",
    description:
      "Stops sharing the trip with a member (userId from list_trip_members); they can no longer see it. Only the owner can do this (forbidden otherwise), and the owner cannot be removed. Returns the changeId and the members.",
    input: z.object({
      tripId: id("trip"),
      userId: z.string().trim().min(1).describe("The member's userId, from list_trip_members."),
    }),
    mutates: true,
    rest: { method: "DELETE", path: "/trips/:tripId/members/:userId" },
    run: ({ services, actor }, { tripId, userId }) => services.members.unshare(actor, tripId, userId),
  }),

  defineTool({
    name: "leave_trip",
    title: "Leave a trip",
    description:
      "Removes you from a trip someone shared with you; you can no longer see it. The owner cannot leave their own trip. Returns the changeId and the remaining members.",
    input: z.object({ tripId: id("trip") }),
    mutates: true,
    rest: { method: "POST", path: "/trips/:tripId/leave" },
    run: ({ services, actor }, { tripId }) => services.members.leave(actor, tripId),
  }),

  defineTool({
    name: "list_users",
    title: "List users",
    description:
      "Lists everyone who has signed in to this app (id, username, displayName), to pick someone to share a trip with. Empty in single-user mode.",
    input: z.object({}),
    mutates: false,
    rest: { method: "GET", path: "/users" },
    run: ({ services }) => services.members.listUsers(),
  }),
];
