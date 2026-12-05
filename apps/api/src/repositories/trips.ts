import type { Member, Role, TripListItem, TripRef } from "@trippr/contracts";
import type { GraphClient } from "../db/graph";
import { newId, nowIso } from "../ids";
import { cypher } from "./queries";
import { num } from "./util";

export function tripsRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  const read = { readOnly: true };
  return {
    async listForUser(userId: string): Promise<TripListItem[]> {
      const rows = await db.query<{ trip: TripRef; role: Role; routeCount: number }>(
        q("trips/list-mine"),
        { userId },
        read,
      );
      return rows.map((r) => ({ ...r.trip, role: r.role, routeCount: num(r.routeCount) }));
    },

    /** Returns the trip id and its first (current) route's id. */
    async create(userId: string, input: { name: string; startDate: string; homeCity?: string; travellers?: number; latestReturn?: string | null }) {
      const id = newId("trip");
      const routeId = newId("rt");
      await db.query(q("trips/create"), {
        userId,
        id,
        routeId,
        name: input.name,
        startDate: input.startDate,
        homeCity: input.homeCity ?? null,
        travellers: input.travellers ?? 1,
        latestReturn: input.latestReturn ?? null,
        now: nowIso(),
      });
      return { id, routeId };
    },

    async get(tripId: string): Promise<TripRef | null> {
      const [row] = await db.query<{ trip: TripRef }>(q("trips/get"), { tripId }, read);
      return row?.trip ?? null;
    },

    /** latestReturn: undefined leaves it, null clears it. */
    async patch(tripId: string, input: { name?: string; startDate?: string; homeCity?: string; travellers?: number; latestReturn?: string | null; budgetPerPerson?: number | null; styleStay?: number; styleFood?: number; styleActivities?: number }) {
      await db.query(q("trips/patch"), {
        tripId,
        name: input.name ?? null,
        startDate: input.startDate ?? null,
        homeCity: input.homeCity ?? null,
        travellers: input.travellers ?? null,
        setLatestReturn: input.latestReturn !== undefined,
        latestReturn: input.latestReturn ?? null,
        setBudget: input.budgetPerPerson !== undefined,
        budgetPerPerson: input.budgetPerPerson ?? null,
        styleStay: input.styleStay ?? null,
        styleFood: input.styleFood ?? null,
        styleActivities: input.styleActivities ?? null,
      });
    },

    members: (tripId: string) => db.query<Member>(q("trips/members"), { tripId }, read),

    async routeIds(tripId: string): Promise<string[]> {
      const rows = await db.query<{ id: string }>(q("trips/route-ids"), { tripId }, read);
      return rows.map((r) => r.id);
    },

    async setMemberRole(tripId: string, userId: string, role: Role) {
      await db.query(q("trips/set-member-role"), { tripId, userId, role, now: nowIso() });
    },

    async removeMember(tripId: string, userId: string) {
      await db.query(q("trips/remove-member"), { tripId, userId });
    },

    async createInvite(tripId: string, userId: string, role: Role, token: string, expiresAt: string) {
      await db.query(q("invites/create"), { tripId, userId, role, token, expiresAt, now: nowIso() });
    },

    async getInvite(token: string) {
      const [row] = await db.query<{ role: Role; expiresAt: string; trip: TripRef }>(
        q("invites/get"),
        { token },
        read,
      );
      return row ?? null;
    },

    async deleteInvite(token: string) {
      await db.query(q("invites/delete"), { token });
    },
  };
}
