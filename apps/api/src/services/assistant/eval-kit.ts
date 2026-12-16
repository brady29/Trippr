/**
 * What scripts/eval-agent.ts needs (as @gadaboo/api/agent-eval): a throwaway
 * graph seeded with the real trip, the API on it with the real Gemini agent,
 * and a signed-in owner. Not used by the app.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AssistantProposalKind, AssistantTurn, ChangeSetUndoResult, RouteView } from "@gadaboo/contracts";

export type { AssistantProposalKind, AssistantTurn };
import { buildApp } from "../../app";
import { loadConfig } from "../../config";
import { applySchema, createGraphClient } from "../../db";
import { migrateGraphExplorer } from "../../db/explorer-migration";
import { seedDatabase } from "../../db/seed";
import { createGemini } from "../gemini/client";
import { createGeminiAssistantModel } from "./model";

export interface AgentEval {
  tripId: string;
  /** Asks the agent as the trip's owner and returns the finished answer (or the error it streamed). */
  ask(message: string): Promise<{ turn: AssistantTurn | null; error: string | null }>;
  route(routeId?: string): Promise<RouteView>;
  undo(changeSetId: string): Promise<{ status: number; body: ChangeSetUndoResult | { error: { message: string } } }>;
  /** Clears the owner's thread, so each request starts fresh. */
  clear(): Promise<void>;
  close(): Promise<void>;
}

export async function startAgentEval(options: { rootDir: string; env?: Record<string, string | undefined> }): Promise<AgentEval | null> {
  const graph = `gadaboo_eval_${randomBytes(4).toString("hex")}`;
  const config = loadConfig({
    ...process.env,
    NODE_ENV: "test",
    FALKORDB_GRAPH: graph,
    APP_JWT_SECRET: "eval-secret-eval-secret-eval-secret-123",
    AUTH_DEV_LOGIN: "true",
    LOG_LEVEL: "warn",
    INBOX_LINK_PREVIEWS: "false",
    GEOCODER: "none",
    SEARCH_EMBEDDER: "off",
    INBOX_LOOKUP: "off",
    ASSISTANT_DAILY_LIMIT: "1000",
    PLANNER_PROVIDER: "rules",
    ...options.env,
  });
  const gemini = createGemini(config);
  if (!gemini) return null;
  const db = await createGraphClient(config);
  if (db.dialect === "neo4j") throw new Error("eval:agent runs on a throwaway FalkorDB graph only.");
  await applySchema(db, readFileSync(resolve(options.rootDir, `db/schema/${db.dialect}.cypher`), "utf8"));
  const ownerInvite = `owner-${randomBytes(8).toString("hex")}`;
  await seedDatabase(db, { seedDir: resolve(options.rootDir, "seed"), ownerInviteToken: ownerInvite, world: false });
  await migrateGraphExplorer(db, { seedDir: resolve(options.rootDir, "seed") });
  const app = await buildApp({ config, db, logger: false, assistantModel: createGeminiAssistantModel(gemini, { model: config.ASSISTANT_MODEL }), plannerModel: null });

  const call = async (method: "GET" | "POST" | "DELETE", url: string, token: string | null, payload?: object) => {
    const res = await app.inject({ method, url, ...(payload ? { payload } : {}), headers: token ? { authorization: `Bearer ${token}` } : {} });
    return res;
  };
  const login = await call("POST", "/auth/dev-login", null, { name: "Eval Owner" });
  const token = (login.json() as { token: string }).token;
  await call("POST", `/invites/${ownerInvite}/accept`, token, {});
  const tripId = "asia-2027";

  return {
    tripId,
    async ask(message) {
      const res = await call("POST", `/trips/${tripId}/assistant`, token, { message });
      if (res.statusCode !== 200) return { turn: null, error: `${res.statusCode} ${res.body.slice(0, 200)}` };
      const blocks = res.body.split("\n\n");
      for (const block of blocks.reverse()) {
        const event = /^event: (.+)$/m.exec(block)?.[1];
        const data = /^data: (.+)$/m.exec(block)?.[1];
        if (!event || !data) continue;
        if (event === "done") return { turn: (JSON.parse(data) as { turn: AssistantTurn }).turn, error: null };
        if (event === "error") return { turn: null, error: (JSON.parse(data) as { message?: string }).message ?? "error" };
      }
      return { turn: null, error: "No answer" };
    },
    async route(routeId = "route-main") {
      return (await call("GET", `/routes/${routeId}`, token)).json() as RouteView;
    },
    async undo(changeSetId) {
      const res = await call("POST", `/changesets/${changeSetId}/undo`, token, {});
      return { status: res.statusCode, body: res.json() };
    },
    async clear() {
      await call("DELETE", `/trips/${tripId}/assistant`, token);
    },
    async close() {
      await app.close();
      await db.dropAll();
      await db.close();
    },
  };
}
