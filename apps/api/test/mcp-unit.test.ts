/**
 * The MCP server with a real MCP client over the SDK's in-memory transport: the tool list an AI app sees, and how each
 * call reaches the agent's tools. The trip, roles and tools are stand-ins; test/mcp.test.ts runs it against the API.
 */
import type { Role } from "@gadaboo/contracts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod/v4";
import { tool, ToolError, type AnyTool } from "../src/ai";
import type { AuthUser } from "../src/auth";
import { forbidden } from "../src/errors";
import { createMcpServer, type McpContext } from "../src/mcp/server";

const member: AuthUser = { id: "u1", name: "Sam", isDemo: false };

interface Fake {
  roles: Record<string, Role>;
  calls: { name: string; args: unknown; app: string }[];
  charged: number;
  logged: unknown[];
}

function fakeContext(fake: Fake): McpContext {
  const agentTools = (role: Role, app: string): AnyTool[] => {
    const record = (name: string) => async (args: unknown) => {
      fake.calls.push({ name, args, app });
      if (name === "get_route" && (args as { routeId?: string }).routeId === "boom") throw new Error("database down");
      if (name === "get_route" && (args as { routeId?: string }).routeId === "nope") throw new ToolError("No route nope in this trip.");
      return JSON.stringify({ ok: name });
    };
    const write =
      role === "viewer"
        ? tool({ name: "suggest_to_editors", description: "", input: z.unknown(), run: record("suggest_to_editors") })
        : tool({ name: "propose_changes", description: "", input: z.unknown(), run: record("propose_changes") });
    return [tool({ name: "get_route", description: "", input: z.object({ routeId: z.string().optional() }), run: record("get_route") }), write];
  };
  return {
    read: async () => [
      { id: "kyoto", name: "Kyoto spring", startDate: "2027-04-01", role: "owner", routeCount: 2, homeCity: "Toronto" },
      { id: "old", name: "Old trip", startDate: "2020-01-01", role: "owner", routeCount: 1, archivedAt: "2021-01-01" },
    ],
    guards: {
      trip: async (_user: AuthUser, tripId: string) => {
        const role = fake.roles[tripId];
        if (!role) throw forbidden("This needs the viewer role on the trip");
        return { role };
      },
    } as unknown as McpContext["guards"],
    assistant: {
      appTools: async (_user: AuthUser, tripId: string, role: Role, app: string) => ({ snapshot: `Snapshot of ${tripId}`, tools: agentTools(role, app) }),
    } as unknown as McpContext["assistant"],
    ai: {
      guard: async <T>(_who: unknown, _kind: unknown, fn: () => Promise<T>) => {
        fake.charged += 1;
        return fn();
      },
    } as unknown as McpContext["ai"],
    log: { error: (obj: unknown) => fake.logged.push(obj) } as unknown as McpContext["log"],
  };
}

const open: Client[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((c) => c.close()));
});

async function connect(fake: Fake, user: AuthUser = member) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createMcpServer(fakeContext(fake), user, "Claude").connect(serverSide);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(clientSide);
  open.push(client);
  return client;
}

const fresh = (roles: Record<string, Role> = { kyoto: "editor" }): Fake => ({ roles, calls: [], charged: 0, logged: [] });
const textOf = (result: Awaited<ReturnType<Client["callTool"]>>) => (result.content as { text: string }[])[0]!.text;

describe("the MCP server", () => {
  it("introduces itself and lists the agent's tools, each with a tripId, read-only but for suggest_changes", async () => {
    const client = await connect(fresh());
    expect(client.getServerVersion()).toMatchObject({ name: "gadaboo" });
    expect(client.getInstructions()).toContain("list_trips");
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    expect(names.slice(0, 2)).toEqual(["list_trips", "get_trip"]);
    expect(names).toEqual(expect.arrayContaining(["get_route", "search_flights", "suggest_changes"]));
    expect(names).not.toContain("propose_changes");
    for (const t of tools.filter((t) => t.name !== "list_trips")) expect(t.inputSchema.required).toContain("tripId");
    expect(tools.filter((t) => t.annotations?.readOnlyHint === false).map((t) => t.name)).toEqual(["suggest_changes"]);
    const suggest = tools.find((t) => t.name === "suggest_changes")!;
    expect(JSON.stringify(suggest.inputSchema)).toContain("add_leg");
    expect(suggest.annotations).toMatchObject({ destructiveHint: false });
  });

  it("lists trips that aren't archived", async () => {
    const client = await connect(fresh());
    const trips = JSON.parse(textOf(await client.callTool({ name: "list_trips", arguments: {} })));
    expect(trips).toEqual([{ id: "kyoto", name: "Kyoto spring", startDate: "2027-04-01", homeCity: "Toronto", role: "owner", routes: 2 }]);
  });

  it("answers get_trip with the agent's snapshot and runs a read tool without the tripId", async () => {
    const fake = fresh();
    const client = await connect(fake);
    expect(textOf(await client.callTool({ name: "get_trip", arguments: { tripId: "kyoto" } }))).toBe("Snapshot of kyoto");
    expect(textOf(await client.callTool({ name: "get_route", arguments: { tripId: "kyoto", routeId: "r1" } }))).toBe('{"ok":"get_route"}');
    expect(fake.calls).toEqual([{ name: "get_route", args: { routeId: "r1" }, app: "Claude" }]);
    expect(fake.charged).toBe(0);
  });

  it("makes suggestions as cards: an editor's to apply, a viewer's for the editors, each charged as an agent turn", async () => {
    const fake = fresh({ kyoto: "editor", lima: "viewer" });
    const client = await connect(fake);
    await client.callTool({ name: "suggest_changes", arguments: { tripId: "kyoto", proposals: [{ kind: "set_nights" }] } });
    await client.callTool({ name: "suggest_changes", arguments: { tripId: "lima", proposals: [] } });
    expect(fake.calls.map((c) => [c.name, c.args])).toEqual([
      ["propose_changes", { proposals: [{ kind: "set_nights" }] }],
      ["suggest_to_editors", { proposals: [] }],
    ]);
    expect(fake.charged).toBe(2);
  });

  it("gives refusals, bad arguments and tool errors back as error results the AI app can read", async () => {
    const fake = fresh();
    const client = await connect(fake);
    const notMine = await client.callTool({ name: "get_trip", arguments: { tripId: "someone-elses" } });
    expect(notMine.isError).toBe(true);
    expect(textOf(notMine)).toBe("This needs the viewer role on the trip");
    expect(textOf(await client.callTool({ name: "get_trip", arguments: {} }))).toBe("tripId is required: take one from list_trips.");
    const bad = await client.callTool({ name: "get_route", arguments: { tripId: "kyoto", routeId: 7 } });
    expect(bad.isError).toBe(true);
    expect(textOf(bad)).toMatch(/^Invalid arguments/);
    expect(textOf(await client.callTool({ name: "get_route", arguments: { tripId: "kyoto", routeId: "nope" } }))).toBe("No route nope in this trip.");
    // Anything else is logged and not shown.
    expect(textOf(await client.callTool({ name: "get_route", arguments: { tripId: "kyoto", routeId: "boom" } }))).toBe("That lookup failed. Try again.");
    expect(fake.logged).toHaveLength(1);
    expect(textOf(await client.callTool({ name: "drop_tables", arguments: {} }))).toBe("No tool called drop_tables.");
  });

  it("tells the demo account it can't suggest", async () => {
    const fake = fresh();
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const ctx = fakeContext(fake);
    ctx.assistant = { appTools: async () => ({ snapshot: "", tools: [] }) } as unknown as McpContext["assistant"];
    await createMcpServer(ctx, { ...member, isDemo: true }, "Claude").connect(serverSide);
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(clientSide);
    open.push(client);
    expect(textOf(await client.callTool({ name: "suggest_changes", arguments: { tripId: "kyoto", proposals: [] } }))).toBe("The demo account can't suggest changes.");
  });
});

describe("POST /mcp over HTTP", () => {
  it("serves a real MCP client, refuses a revoked token, and has no GET stream", async () => {
    const { default: Fastify } = await import("fastify");
    const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
    const { mcpRoutes } = await import("../src/routes/mcp");
    const fake = fresh();
    const base = fakeContext(fake);
    let generation = 1;
    const app = Fastify();
    // Stands in for the app's auth hook: "good" is a current AI-app token, "old" one from before a revoke.
    app.addHook("preHandler", async (req) => {
      const token = req.headers.authorization?.slice(7);
      if (token) req.authUser = { ...member, mcp: { generation: token === "good" ? 1 : 0, app: "Claude Desktop" } };
    });
    const ctx = {
      ...base,
      members: { as: async () => ({ read: base.read }) },
      repos: { users: { mcpGeneration: async () => generation } },
      user: (req: { authUser?: AuthUser }) => req.authUser!,
    };
    mcpRoutes(app, ctx as never);
    const url = new URL(`${await app.listen({ port: 0, host: "127.0.0.1" })}/mcp`);
    try {
      const client = new Client({ name: "http-test", version: "1.0.0" });
      await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { authorization: "Bearer good" } } }));
      expect((await client.listTools()).tools.length).toBeGreaterThan(5);
      expect(textOf(await client.callTool({ name: "get_trip", arguments: { tripId: "kyoto" } }))).toBe("Snapshot of kyoto");
      await client.callTool({ name: "suggest_changes", arguments: { tripId: "kyoto", proposals: [] } });
      // The token names the AI app on its cards.
      expect(fake.calls.at(-1)!.app).toBe("Claude Desktop");
      await client.close();

      const post = (token?: string) =>
        fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        });
      const none = await post();
      expect(none.status).toBe(401);
      expect(none.headers.get("www-authenticate")).toMatch(/^Bearer /);
      expect((await post("old")).status).toBe(401);
      generation = 2;
      expect((await post("good")).status).toBe(401);
      expect((await fetch(url)).status).toBe(405);
    } finally {
      await app.close();
    }
  });
});
