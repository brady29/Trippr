import type { Member, Role, TripListItem, TripRef } from "@gadaboo/contracts";
import type { TripShape } from "@gadaboo/rules";
import type { GraphClient } from "../db/graph";
import { DEMO_USER_ID } from "../demo";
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
    async create(
      userId: string,
      input: {
        name: string;
        startDate: string;
        shape?: TripShape | null;
        homeCity?: string;
        travellers?: number;
        latestReturn?: string | null;
        home?: { code: string; lat: number; lon: number } | null;
        styleStay?: number;
        styleFood?: number;
        styleActivities?: number;
        styleFlight?: number;
        budgetPerPerson?: number | null;
        budgetMode?: "set" | "flexible" | "unknown" | null;
        /** The quiz answers as JSON, when the trip was made with them. */
        setupAnswers?: string | null;
      },
    ) {
      const id = newId("trip");
      const routeId = newId("rt");
      await db.query(q("trips/create"), {
        userId,
        id,
        routeId,
        name: input.name,
        startDate: input.startDate,
        shape: input.shape ?? null,
        homeCity: input.homeCity ?? null,
        travellers: input.travellers ?? 1,
        latestReturn: input.latestReturn ?? null,
        homeCityCode: input.home?.code ?? null,
        homeLat: input.home?.lat ?? null,
        homeLon: input.home?.lon ?? null,
        styleStay: input.styleStay ?? null,
        styleFood: input.styleFood ?? null,
        styleActivities: input.styleActivities ?? null,
        styleFlight: input.styleFlight ?? null,
        budgetPerPerson: input.budgetPerPerson ?? null,
        budgetMode: input.budgetMode ?? null,
        setupAnswers: input.setupAnswers ?? null,
        now: nowIso(),
      });
      return { id, routeId };
    },

    async get(tripId: string): Promise<TripRef | null> {
      const [row] = await db.query<{ trip: TripRef }>(q("trips/get"), { tripId }, read);
      return row?.trip ?? null;
    },

    /**
     * latestReturn, budgetPerPerson and home: undefined leaves them, null clears them. With `guard`, nothing is
     * written (and it returns false) if the trip's dates or shape changed since the caller read them.
     */
    async patch(
      tripId: string,
      input: {
        name?: string;
        startDate?: string;
        shape?: TripShape;
        homeCity?: string;
        travellers?: number;
        latestReturn?: string | null;
        budgetPerPerson?: number | null;
        styleStay?: number;
        styleFood?: number;
        styleActivities?: number;
        styleFlight?: number;
        home?: { code: string; lat: number; lon: number } | null;
        /** true puts the trip away (stamped with the time), false brings it back, undefined leaves it. */
        archived?: boolean;
      },
      guard?: { startDate: string; latestReturn: string | null; shape: string | null },
    ): Promise<boolean> {
      const rows = await db.query<{ id: string }>(q("trips/patch"), {
        tripId,
        name: input.name ?? null,
        startDate: input.startDate ?? null,
        shape: input.shape ?? null,
        homeCity: input.homeCity ?? null,
        travellers: input.travellers ?? null,
        setLatestReturn: input.latestReturn !== undefined,
        latestReturn: input.latestReturn ?? null,
        setBudget: input.budgetPerPerson !== undefined,
        budgetPerPerson: input.budgetPerPerson ?? null,
        styleStay: input.styleStay ?? null,
        styleFood: input.styleFood ?? null,
        styleActivities: input.styleActivities ?? null,
        styleFlight: input.styleFlight ?? null,
        setHome: input.home !== undefined,
        homeCityCode: input.home?.code ?? null,
        homeLat: input.home?.lat ?? null,
        homeLon: input.home?.lon ?? null,
        setArchived: input.archived !== undefined,
        archivedAt: input.archived ? nowIso() : null,
        guard: guard != null,
        guardStart: guard?.startDate ?? null,
        guardLatest: guard?.latestReturn ?? null,
        guardShape: guard?.shape ?? null,
      });
      return rows.length > 0;
    },

    /**
     * Deletes the trip and everything in it: routes, stops and tickets, its library, expenses, to-dos, inbox,
     * invites, chats and feeds. One statement that locks what it deletes first, so it is all or nothing even while trip
     * setup or a friend is writing to the trip.
     */
    async remove(tripId: string) {
      await db.query(q("trips/delete"), { tripId, now: nowIso() });
    },

    /** The people on the trip. The demo account can open the demo trip but is a visitor, never one of the group. */
    members: async (tripId: string) => (await db.query<Member>(q("trips/members"), { tripId }, read)).filter((m) => m.id !== DEMO_USER_ID),

    async routeIds(tripId: string): Promise<string[]> {
      const rows = await db.query<{ id: string }>(q("trips/route-ids"), { tripId }, read);
      return rows.map((r) => r.id);
    },

    /** The Current route's id: the route marked current, else the trip's first route; null when it has none. */
    async currentRouteId(tripId: string): Promise<string | null> {
      const [row] = await db.query<{ id: string }>(q("trips/current-route"), { tripId }, read);
      return row?.id ?? null;
    },

    /** The trip's routes by age, named, without loading their stops. */
    async routeList(tripId: string): Promise<{ id: string; name: string; isCurrent: boolean }[]> {
      const rows = await db.query<{ id: string; name: string; isCurrent: boolean | null }>(q("trips/route-list"), { tripId }, read);
      return rows.map((r) => ({ id: r.id, name: r.name, isCurrent: Boolean(r.isCurrent) }));
    },

    async setMemberRole(tripId: string, userId: string, role: Role) {
      await db.query(q("trips/set-member-role"), { tripId, userId, role, now: nowIso() });
    },

    async removeMember(tripId: string, userId: string) {
      await db.query(q("trips/remove-member"), { tripId, userId });
    },

    /** Only the made-up sample trip (seed/demo-trip.json) may be opened by the public demo account. */
    async isSample(tripId: string): Promise<boolean> {
      const [row] = await db.query<{ sample: boolean }>(q("trips/is-sample"), { tripId }, read);
      return row?.sample === true;
    },

    /** Take the demo account off every trip but the sample trip it is meant to see. */
    async scopeDemoAccount(tripId: string) {
      await db.query(q("trips/demo-scope"), { userId: DEMO_USER_ID, tripId });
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
