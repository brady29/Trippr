import type { BookingProviderId, BookingRecordStatus } from "@gadaboo/contracts";
import type { GraphClient } from "../db/graph";
import { cypher } from "./queries";
import { num, str } from "./util";

/**
 * A booking made through the booking provider, as stored on (:Booking). It holds what was booked and its state, the
 * member who booked it and the provider's reference. No traveller names, emails or card details: the provider keeps
 * those.
 */
export interface StoredBooking {
  id: string;
  tripId: string;
  userId: string;
  userName: string;
  provider: BookingProviderId;
  kind: "activity" | "stay";
  activityId: string | null;
  stopId: string | null;
  routeId: string | null;
  hotelId: string | null;
  title: string;
  offerId: string;
  offerTitle: string;
  date: string | null;
  endDate: string | null;
  people: number;
  amount: number;
  currency: string;
  freeCancelUntil: string | null;
  status: BookingRecordStatus;
  sessionId: string | null;
  reference: string | null;
  createdAt: string;
  updatedAt: string;
  confirmedAt: string | null;
}

export type NewBooking = Omit<StoredBooking, "userName" | "sessionId" | "reference" | "confirmedAt" | "updatedAt">;

/** Properties to write: unset ones are left out rather than written as null. */
const defined = (props: Record<string, unknown>) => Object.fromEntries(Object.entries(props).filter(([, v]) => v !== null && v !== undefined));

const STATUSES: readonly BookingRecordStatus[] = ["pending", "confirmed", "cancelled", "failed"];

function toBooking(row: { b: Record<string, unknown>; userId: unknown; userName: unknown }): StoredBooking {
  const b = row.b;
  const status = STATUSES.includes(b.status as BookingRecordStatus) ? (b.status as BookingRecordStatus) : "pending";
  return {
    id: String(b.id),
    tripId: String(b.tripId),
    userId: String(row.userId),
    userName: String(row.userName ?? ""),
    provider: String(b.provider) as BookingProviderId,
    kind: b.kind === "stay" ? "stay" : "activity",
    activityId: str(b.activityId),
    stopId: str(b.stopId),
    routeId: str(b.routeId),
    hotelId: str(b.hotelId),
    title: String(b.title ?? ""),
    offerId: String(b.offerId ?? ""),
    offerTitle: String(b.offerTitle ?? ""),
    date: str(b.date),
    endDate: str(b.endDate),
    people: num(b.people, 1),
    amount: num(b.amount),
    currency: String(b.currency ?? "CAD"),
    freeCancelUntil: str(b.freeCancelUntil),
    status,
    sessionId: str(b.sessionId),
    reference: str(b.reference),
    createdAt: String(b.createdAt ?? ""),
    updatedAt: String(b.updatedAt ?? b.createdAt ?? ""),
    confirmedAt: str(b.confirmedAt),
  };
}

/** Booking records (spec feature 3, step 2). */
export function bookingRecordsRepository(db: GraphClient) {
  const q = (name: string) => cypher(`booking-records/${name}`, db.dialect);
  const read = { readOnly: true };
  type Row = { b: Record<string, unknown>; userId: unknown; userName: unknown };
  return {
    async create(booking: NewBooking): Promise<string | null> {
      const { userId, tripId, ...rest } = booking;
      const [row] = await db.query<{ id: string }>(q("create"), { userId, tripId, props: defined({ ...rest, tripId, updatedAt: rest.createdAt }) });
      return row?.id ?? null;
    },

    async get(id: string): Promise<StoredBooking | null> {
      const [row] = await db.query<Row>(q("get"), { id }, read);
      return row ? toBooking(row) : null;
    },

    async forTrip(tripId: string): Promise<StoredBooking[]> {
      const rows = await db.query<Row>(q("by-trip"), { tripId }, read);
      return rows.map(toBooking);
    },

    /** Set some of a record's state (its checkout session, or how it settled). */
    async update(
      id: string,
      props: Partial<Pick<StoredBooking, "sessionId" | "status" | "reference" | "confirmedAt">> & { updatedAt: string },
    ): Promise<void> {
      await db.query(q("update"), { id, props: defined(props) });
    },
  };
}
