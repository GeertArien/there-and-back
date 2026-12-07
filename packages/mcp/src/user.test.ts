import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AccountService, TOOLS, createPrismaStore } from "@there-and-back/core";
import { createTestServices, type TestServices } from "@there-and-back/core/testing";
import { buildMcpServer } from "./server.js";
import { userArgument } from "./user-arg.js";

describe("the stdio program's --user", () => {
  it("reads --user, --user= and MCP_USER, the argument first", () => {
    expect(userArgument(["--user", "ann"], {})).toBe("ann");
    expect(userArgument(["--user=bob"], { MCP_USER: "ann" })).toBe("bob");
    expect(userArgument([], { MCP_USER: " cat " })).toBe("cat");
    expect(userArgument([], {})).toBeUndefined();
    expect(userArgument(["--user"], {})).toBeUndefined();
  });
});

describe("an MCP server acting for a user (decision 51)", () => {
  let t: TestServices;
  const clients: Client[] = [];

  beforeAll(async () => {
    t = await createTestServices();
  });
  afterAll(async () => {
    for (const c of clients) await c.close();
    await t.cleanup();
  });

  async function connect(userId: string) {
    const server = buildMcpServer({ tools: TOOLS, services: t.services, actorLabel: "Test client", userId });
    const client = new Client({ name: "test", version: "0.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    clients.push(client);
    return client;
  }
  const json = (res: Awaited<ReturnType<Client["callTool"]>>) => JSON.parse((res.content as { text: string }[])[0]!.text);

  it("sees and changes only that user's trips", async () => {
    const accounts = new AccountService(createPrismaStore(t.db.prisma));
    const claims = (u: string) => ({ issuer: "https://idp", subject: u, username: u, displayName: u.toUpperCase(), email: null, groups: [] });
    const ann = (await accounts.signIn(claims("ann"))).user;
    const bob = (await accounts.signIn(claims("bob"))).user;

    const annClient = await connect(ann.id);
    const bobClient = await connect(bob.id);
    const { trip } = json(await annClient.callTool({ name: "create_trip", arguments: { title: "Ann's" } }));
    expect(trip.role).toBe("owner");

    const refused = await bobClient.callTool({ name: "get_trip", arguments: { tripId: trip.id } });
    expect(refused.isError).toBe(true);
    expect(json(refused)).toMatchObject({ error: { code: "not_found" } });
    expect(json(await bobClient.callTool({ name: "list_trips", arguments: {} })).trips).toEqual([]);

    await annClient.callTool({ name: "share_trip", arguments: { tripId: trip.id, username: "bob" } });
    await bobClient.callTool({ name: "update_brief", arguments: { tripId: trip.id, brief: "From Bob's client." } });
    const { changes } = json(await annClient.callTool({ name: "list_changes", arguments: { tripId: trip.id, limit: 1 } }));
    expect(changes[0]).toMatchObject({ actor: { kind: "ai", label: "Test client", userId: bob.id } });
  });
});
