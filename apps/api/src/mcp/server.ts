import type { TripListItem } from "@gadaboo/contracts";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult, type Tool as McpTool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod/v4";
import { ToolError } from "../ai";
import { jsonSchemaOf } from "../ai/json";
import type { AppContext } from "../app";
import type { AuthUser } from "../auth";
import { AppError } from "../errors";
import { PROPOSE_DESCRIPTION, PROPOSE_TOOL_NAME, proposeInput, SUGGEST_TOOL_NAME } from "../services/assistant/proposals";
import { TOOLS } from "../services/assistant/tools";

/**
 * Gadaboo as an MCP server: what an AI app (Claude, ChatGPT, an IDE) can do with a member's trips. The tools are the
 * agent's own, so an AI app reads exactly what the agent reads, through the same role checks, and its changes are the
 * agent's checked suggestion cards, which the member applies in Gadaboo. One server per HTTP request (stateless).
 */
export type McpContext = Pick<AppContext, "assistant" | "guards" | "ai" | "log"> & { read: (user: AuthUser, path: string) => Promise<unknown> };

const TRIP_ID = { type: "string", description: "A trip id from list_trips." } as const;
const SUGGEST_NAME = "suggest_changes";
const CALL_TIMEOUT_MS = 60_000;

const INSTRUCTIONS =
  "Gadaboo is a shared planner for group trips. Start with list_trips, then get_trip for the trip's snapshot (routes, stops, dates, bookings, ideas and their ids). " +
  "The other tools look things up in one trip. suggest_changes writes changes as cards in the member's Gadaboo agent thread; nothing changes until the member applies them there. " +
  "Prices are in CAD. Ids come from get_trip or the other tools' results.";

interface CatalogueEntry {
  tool: McpTool;
  /** The agent tool it runs (null: answered here). */
  runs: string | null;
}

/** The agent's read tools with a tripId, plus list_trips, get_trip and suggest_changes. Built once. */
function catalogue(): CatalogueEntry[] {
  const withTrip = (schema: Record<string, unknown>) => ({
    ...schema,
    type: "object",
    properties: { tripId: TRIP_ID, ...((schema.properties as object | undefined) ?? {}) },
    required: ["tripId", ...((schema.required as string[] | undefined) ?? [])],
  });
  const read = { readOnlyHint: true, openWorldHint: false } as const;
  return [
    {
      runs: null,
      tool: {
        name: "list_trips",
        description: "The trips this member is on (not archived ones): id, name, start date, home city, their role and how many routes.",
        inputSchema: { type: "object", properties: {} },
        annotations: { title: "List trips", ...read },
      },
    },
    {
      runs: null,
      tool: {
        name: "get_trip",
        description: "One trip's snapshot, as the Gadaboo agent reads it: members, routes, the current route's stops with dates and nights, bookings, ideas and open checks, each with its id.",
        inputSchema: { type: "object", properties: { tripId: TRIP_ID }, required: ["tripId"] },
        annotations: { title: "Get trip", ...read },
      },
    },
    ...TOOLS.map((def) => ({
      runs: def.name,
      tool: {
        name: def.name,
        description: def.description,
        inputSchema: withTrip(jsonSchemaOf(def.schema)) as McpTool["inputSchema"],
        annotations: { title: def.name.replace(/_/g, " "), readOnlyHint: true, openWorldHint: def.name === "search_flights" },
      },
    })),
    {
      runs: SUGGEST_NAME,
      tool: {
        name: SUGGEST_NAME,
        description: `${PROPOSE_DESCRIPTION} The cards appear in the member's Gadaboo agent thread: an editor applies them there, and a viewer can post them in trip chat for an editor. Tell the member to open the trip in Gadaboo.`,
        inputSchema: withTrip(jsonSchemaOf(proposeInput)) as McpTool["inputSchema"],
        annotations: { title: "Suggest changes", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      },
    },
  ];
}

let built: CatalogueEntry[] | null = null;
const entries = () => (built ??= catalogue());

const tripArgs = z.looseObject({ tripId: z.string().min(1).max(64) });

const text = (value: unknown, isError = false): CallToolResult => ({
  content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }],
  ...(isError ? { isError: true } : {}),
});

/** One call, as `user`: a refusal or a bad argument comes back as an error result the AI app can read. */
async function call(ctx: McpContext, user: AuthUser, app: string, name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  const entry = entries().find((e) => e.tool.name === name);
  if (!entry) return text(`No tool called ${name}.`, true);
  try {
    if (name === "list_trips") {
      const trips = (await ctx.read(user, "/trips")) as TripListItem[];
      return text(trips.filter((t) => !t.archivedAt).map((t) => ({ id: t.id, name: t.name, startDate: t.startDate, homeCity: t.homeCity ?? null, role: t.role, routes: t.routeCount })));
    }
    const parsed = tripArgs.safeParse(args);
    if (!parsed.success) return text("tripId is required: take one from list_trips.", true);
    const { tripId, ...rest } = parsed.data;
    const { role } = await ctx.guards.trip(user, tripId, "viewer");
    const work = async () => {
      const { snapshot, tools } = await ctx.assistant.appTools(user, tripId, role, app);
      if (name === "get_trip") return snapshot;
      const wanted = entry.runs === SUGGEST_NAME ? [PROPOSE_TOOL_NAME, SUGGEST_TOOL_NAME] : [entry.runs];
      const agentTool = tools.find((t) => wanted.includes(t.name));
      if (!agentTool) throw new ToolError(user.isDemo ? "The demo account can't suggest changes." : "You can't suggest changes on this trip.");
      const input = agentTool.input.safeParse(rest);
      if (!input.success) throw new ToolError(`Invalid arguments: ${z.prettifyError(input.error)}`);
      const signal = AbortSignal.timeout(CALL_TIMEOUT_MS);
      return agentTool.run(input.data, signal);
    };
    // A suggestion may ask the place lookup (a model call): it counts as one of the member's agent turns.
    const result = entry.runs === SUGGEST_NAME ? await ctx.ai.guard(user, "agent", work) : await work();
    return text(result);
  } catch (error) {
    if (error instanceof ToolError || error instanceof AppError) return text(error.message, true);
    ctx.log.error({ err: error, tool: name }, "mcp tool failed");
    return text("That lookup failed. Try again.", true);
  }
}

/** An MCP server for one request, acting as `user`. `app` names the AI app on its suggestion cards. */
export function createMcpServer(ctx: McpContext, user: AuthUser, app: string): Server {
  const server = new Server({ name: "gadaboo", title: "Gadaboo", version: "1.0.0" }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: entries().map((e) => e.tool) }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => call(ctx, user, app, request.params.name, request.params.arguments ?? {}));
  return server;
}
