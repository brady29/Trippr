/**
 * pnpm db:seed [--force-routes]
 *
 * Loads the real Asia 2027 trip from seed/*.json. Safe to re-run: reference
 * data is refreshed, the trip and its routes are only created once.
 */
import { createGraphClient, dbConfigFromEnv } from "@gadaboo/api/db";
import { migrateGraphExplorer, seedDatabase } from "@gadaboo/api/seed";
import { seedDemoShare } from "@gadaboo/api/demo-share";
import { resolve } from "node:path";

const db = await createGraphClient(dbConfigFromEnv());
try {
  const result = await seedDatabase(db, {
    seedDir: resolve(import.meta.dirname, "../seed"),
    forceRoutes: process.argv.includes("--force-routes"),
    ownerInviteToken: process.env.SEED_OWNER_INVITE,
  });
  const explorer = await migrateGraphExplorer(db, { seedDir: resolve(import.meta.dirname, "../seed") });
  console.log(
    `Graph explorer: ${explorer.hubs} hubs, ${explorer.hubLinks} hub links` +
      (explorer.ran ? `, ${explorer.areas} areas, ${explorer.legsCreated} legs added.` : " (one-time steps already done)."),
  );
  const { counts } = result;
  console.log(
    `Seeded ${counts.countries} countries, ${counts.cities} cities, ${counts.activities} activities, ${counts.links} links.`,
  );
  console.log(
    result.routesSeeded.length
      ? `Trip ${result.tripId}: routes ${result.routesSeeded.join(", ")}.`
      : `Trip ${result.tripId} already existed; routes left as they are (use --force-routes to re-create them).`,
  );
  if (process.env.SHARES === "on") {
    // The demo as a listed shared trip: a copy of the seeded route with names hidden (made once).
    const share = await seedDemoShare(db, { tripId: result.tripId });
    const web = process.env.PUBLIC_WEB_URL ?? "http://localhost:3000";
    console.log(share ? `Demo share${share.created ? " made" : ""}: ${web}/t/${share.slug}` : "Demo share not made: the trip has no route with stops.");
  }
  if (result.ownerInvite) {
    const web = process.env.PUBLIC_WEB_URL ?? "http://localhost:3000";
    console.log(`\nClaim ownership of the trip (expires ${result.ownerInvite.expiresAt}):`);
    console.log(`  ${web}/invite/${result.ownerInvite.token}\n`);
  }
} finally {
  await db.close();
}
