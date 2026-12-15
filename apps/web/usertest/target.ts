/**
 * Where a user test runs.
 *
 * - Remote: USERTEST_URL is a deployed copy (a Vercel preview or production).
 *   Remote deployments talk to the real API and the real trip, so journeys
 *   there only look around: as the read-only demo visitor, or signed out.
 * - Local (no USERTEST_URL): the same throwaway stack as the end-to-end tests
 *   (FalkorDB graph "trippr_e2e", re-seeded every run, local sign-in on), so
 *   journeys can sign in, create trips and change things.
 */
const url = process.env.USERTEST_URL?.trim().replace(/\/+$/, "");

export const target = {
  remote: Boolean(url),
  baseURL: url || "http://localhost:3100",
  /** Journeys that create or change data only run where nothing real can be touched. */
  canWrite: !url,
  /** Vercel "Protection Bypass for Automation" secret, for previews behind Vercel Authentication. */
  bypassSecret: process.env.VERCEL_AUTOMATION_BYPASS_SECRET?.trim() || undefined,
};
