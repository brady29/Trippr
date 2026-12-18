/**
 * CORS on a running API with WEB_ORIGIN holding the site and a preview pattern: a preview deployment's origin gets
 * the allow header, other sites don't.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "./harness";

const SITE = "https://gadaboo.test";
const PREVIEW = "https://gadaboo-git-some-branch-team.vercel.app";
let h: Harness;

beforeAll(async () => {
  h = await startHarness({ env: { WEB_ORIGIN: `${SITE},https://gadaboo-git-*-team.vercel.app` } });
});

afterAll(async () => {
  await h?.close();
});

const preflight = (origin: string) =>
  h.app.inject({
    method: "OPTIONS",
    url: "/auth/config",
    headers: { origin, "access-control-request-method": "GET" },
  });

describe("CORS for preview deployments", () => {
  it("allows the site and a matching preview, and no one else", async () => {
    for (const origin of [SITE, PREVIEW]) {
      const res = await h.app.inject({ method: "GET", url: "/auth/config", headers: { origin } });
      expect(res.headers["access-control-allow-origin"], origin).toBe(origin);
      expect((await preflight(origin)).headers["access-control-allow-origin"], origin).toBe(origin);
    }
    for (const origin of ["https://evil.example", "https://gadaboo-git-x-other.vercel.app"]) {
      const res = await h.app.inject({ method: "GET", url: "/auth/config", headers: { origin } });
      expect(res.headers["access-control-allow-origin"], origin).toBeUndefined();
    }
  });
});
