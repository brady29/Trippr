import type { Me, Role } from "@gadaboo/contracts";
import type { GraphClient } from "../db/graph";
import { nowIso } from "../ids";
import { cypher } from "./queries";

type UserRow = { id: string; name: string; email: string | null; username?: string | null; guest?: boolean | null; createdAt?: string | null };

const toMe = (row: UserRow): Me => ({
  id: row.id,
  name: row.name,
  email: row.email,
  username: row.username ?? null,
  ...(row.guest === true ? { guest: true, guestSince: row.createdAt ?? null } : {}),
});
type RoleRow = { tripId: string; routeId?: string; role: Role | null };

export function usersRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  return {
    async upsert(user: { id: string; name?: string | null; email?: string | null; guest?: boolean }): Promise<Me> {
      const [row] = await db.query<UserRow>(q("users/upsert"), {
        id: user.id,
        name: user.name ?? null,
        email: user.email ?? null,
        guest: user.guest === true,
        now: nowIso(),
      });
      return toMe(row!);
    },
    async update(id: string, patch: { name?: string; email?: string }): Promise<Me | null> {
      const [row] = await db.query<UserRow>(q("users/update"), {
        id,
        name: patch.name ?? null,
        email: patch.email ?? null,
      });
      return row ? toMe(row) : null;
    },
    /** Which generation of AI-app (MCP) tokens is valid for this user; revoking moves it on. */
    async mcpGeneration(id: string): Promise<number> {
      const [row] = await db.query<{ gen: unknown }>(q("users/mcp-gen"), { id }, { readOnly: true });
      return Number(row?.gen ?? 0);
    },
    /** Ends every AI-app token issued so far. */
    async revokeMcp(id: string): Promise<number> {
      const [row] = await db.query<{ gen: unknown }>(q("users/mcp-revoke"), { id });
      return Number(row?.gen ?? 0);
    },
    /** Sets the user's username; null when someone else already has it. */
    async setUsername(id: string, username: string): Promise<Me | null> {
      try {
        const [row] = await db.query<UserRow>(q("users/set-username"), { id, username });
        return row ? toMe(row) : null;
      } catch (error) {
        // The unique constraint: someone else took it between the check and the write.
        if (error instanceof Error && /unique|constraint|already exists/i.test(error.message)) return null;
        throw error;
      }
    },
    async byUsername(username: string): Promise<Me | null> {
      const [row] = await db.query<UserRow>(q("users/by-username"), { username }, { readOnly: true });
      return row ? toMe(row) : null;
    },
  };
}

/** Resolves the trip that owns a resource and the caller's MEMBER_OF role on it. */
export function accessRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  const one = async (name: string, params: Record<string, unknown>) =>
    (await db.query<RoleRow>(q(name), params, { readOnly: true }))[0] ?? null;
  return {
    tripRole: (tripId: string, userId: string) => one("access/trip-role", { tripId, userId }),
    routeRole: (routeId: string, userId: string) => one("access/route-role", { routeId, userId }),
    stopRole: (stopId: string, userId: string) => one("access/stop-role", { stopId, userId }),
    activityRole: (activityId: string, userId: string) => one("access/activity-role", { activityId, userId }),
  };
}
