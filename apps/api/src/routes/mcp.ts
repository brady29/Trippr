import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod/v4";
import type { AppContext } from "../app";
import { MCP_TOKEN_DAYS, type AuthUser } from "../auth";
import { forbidden, unauthorized } from "../errors";
import { createMcpServer } from "../mcp/server";

const tokenBody = z.object({ app: z.string().trim().min(1).max(40).optional() });

/**
 * Gadaboo for AI apps (MCP, Streamable HTTP, stateless): POST /mcp with a Bearer token. A member makes an AI app's
 * token on their account page (POST /me/ai-apps); it opens /mcp and nothing else, lasts 90 days, and "Disconnect every
 * AI app" (DELETE /me/ai-apps) ends all of them. A normal sign-in token works too, for trying it out.
 */
export function mcpRoutes(app: FastifyInstance, ctx: AppContext) {
  async function caller(req: FastifyRequest, reply: FastifyReply): Promise<AuthUser> {
    reply.header("www-authenticate", 'Bearer realm="gadaboo", error="invalid_token"');
    const user = req.authUser;
    if (!user) throw unauthorized("Sign in: send an AI app token from Gadaboo as a Bearer token.");
    if (user.guest) throw forbidden("Make an account to connect an AI app.");
    if (user.mcp && user.mcp.generation !== (await ctx.repos.users.mcpGeneration(user.id))) {
      throw unauthorized("This AI app was disconnected. Make a new token in Gadaboo.");
    }
    return user;
  }

  app.post("/mcp", async (req, reply) => {
    const user = await caller(req, reply);
    const name = user.mcp?.app ?? "An AI app";
    const server = createMcpServer(
      { assistant: ctx.assistant, guards: ctx.guards, ai: ctx.ai, log: ctx.log, read: async (u, path) => (await ctx.members.as({ id: u.id, name: u.name ?? null, isDemo: u.isDemo })).read(path) },
      user,
      name,
    );
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    reply.hijack();
    reply.raw.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req.raw, reply.raw, req.body);
  });

  // Stateless: no stream to open and no session to end.
  const notHere = async (_req: FastifyRequest, reply: FastifyReply) =>
    reply.code(405).header("allow", "POST").send({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null });
  app.get("/mcp", notHere);
  app.delete("/mcp", notHere);

  /** A token for one AI app. Members only (not guests or the demo account). */
  app.post("/me/ai-apps", async (req) => {
    const user = ctx.user(req);
    if (user.guest || user.isDemo) throw forbidden("Sign in with your own account to connect an AI app.");
    if (user.mcp) throw forbidden("An AI app can't make tokens.");
    const { app: label } = tokenBody.parse(req.body ?? {});
    const generation = await ctx.repos.users.mcpGeneration(user.id);
    const token = await ctx.auth.issueMcp({ id: user.id, name: user.name ?? null, app: label ?? null }, generation);
    const url = `${ctx.config.PUBLIC_API_URL ?? `${req.protocol}://${req.host}`}/mcp`;
    return { token, url, expiresAt: new Date(Date.now() + MCP_TOKEN_DAYS * 86_400_000).toISOString() };
  });

  /** Ends every AI app's token. */
  app.delete("/me/ai-apps", async (req, reply) => {
    const user = ctx.user(req);
    if (user.mcp) throw forbidden("An AI app can't disconnect AI apps.");
    await ctx.repos.users.revokeMcp(user.id);
    return reply.code(204).send();
  });
}
