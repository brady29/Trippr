import { GUEST_LIFETIME_DAYS, hasRole, type ClaimResult } from "@gadaboo/contracts";
import type { Repositories } from "../../repositories";
import type { FileStore } from "../uploads";
import { movePersonInLedger } from "../../routes/expenses";

type Log = { info(obj: unknown, msg?: string): void; warn(obj: unknown, msg?: string): void };

/**
 * Moves a guest's trips and everything they did to a real account (POST /auth/claim), then deletes the guest. It
 * follows the ledger merge (routes/expenses.ts): memberships (the higher role wins when both are on a trip), votes (the
 * account's own vote wins), comments, agent threads, change sets, who made what, to-dos, expenses and the taste quiz.
 * Each step is idempotent, so a claim cut short can simply be sent again.
 */
export async function claimGuest(repos: Repositories, guestId: string, userId: string, log?: Log): Promise<ClaimResult> {
  const trips = await repos.guests.trips(guestId);
  for (const trip of trips) {
    const current = await repos.access.tripRole(trip.id, userId);
    if (!hasRole(current?.role, trip.role)) await repos.trips.setMemberRole(trip.id, userId, trip.role);
  }
  let expenses = 0;
  for (const trip of trips) expenses += await movePersonInLedger(repos, trip.id, guestId, userId);
  const votes = await repos.guests.moveVotes(guestId, userId);
  const comments = await repos.guests.moveWrites(guestId, userId);
  let threads = 0;
  for (const t of await repos.guests.threads(guestId)) {
    const newId = `${t.tripId}:${userId}`;
    // An account that already asked about this trip keeps its own thread; the guest's goes with the guest.
    if (await repos.guests.threadExists(newId)) continue;
    await repos.guests.moveThread(guestId, userId, t.id, newId);
    threads++;
  }
  await repos.guests.moveMade(guestId, userId);
  await repos.guests.movePush(guestId, userId);
  await repos.guests.moveCreatedBy(guestId, userId);
  await repos.guests.moveTodos(guestId, userId);
  await repos.guests.moveShown(guestId, userId);
  const taste = await repos.guests.moveTaste(guestId, userId);
  await repos.guests.remove(guestId);
  log?.info({ guestId, userId, trips: trips.length, votes, comments, threads, expenses }, "guest claimed");
  return { trips: trips.map((t) => t.id), votes, comments, threads, expenses, taste };
}

/**
 * Deletes guests not seen for GUEST_LIFETIME_DAYS, with the trips only they are on (a trip someone else is on stays,
 * without them). Run by the daily reminders job. Returns how many guests were deleted.
 */
export async function deleteStaleGuests(
  repos: Repositories,
  now: Date,
  log: Log,
  options: { dryRun?: boolean; files?: Pick<FileStore, "removeTrip"> | null } = {},
): Promise<number> {
  const before = new Date(now.getTime() - GUEST_LIFETIME_DAYS * 86_400_000).toISOString();
  let deleted = 0;
  for (const guestId of await repos.guests.stale(before)) {
    try {
      const trips = await repos.guests.trips(guestId);
      if (options.dryRun) {
        log.info({ guestId, trips: trips.length }, "would delete an unclaimed guest");
        continue;
      }
      for (const trip of trips) {
        if (trip.others === 0) {
          await repos.trips.remove(trip.id);
          await options.files?.removeTrip(trip.id).catch((err: unknown) => log.warn({ tripId: trip.id, err: String(err) }, "couldn't remove a deleted guest trip's files"));
        } else await repos.trips.removeMember(trip.id, guestId);
      }
      await repos.guests.remove(guestId);
      deleted++;
    } catch (err) {
      log.warn({ guestId, err: String(err) }, "couldn't delete an unclaimed guest");
    }
  }
  if (deleted) log.info({ deleted }, "unclaimed guests deleted");
  return deleted;
}
