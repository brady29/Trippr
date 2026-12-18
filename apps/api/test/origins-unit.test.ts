/**
 * WEB_ORIGIN: exact origins plus narrow patterns for preview deployments. No database.
 */
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";
import { parseWebOrigins, patternProblem } from "../src/origins";

const PREVIEW = "https://gadaboo-git-*-brady-e9fc.vercel.app";

describe("web origins", () => {
  it("lets in the exact origins and the previews that match a pattern", () => {
    const o = parseWebOrigins(`https://gadaboo.ca, ${PREVIEW}`);
    expect(o.allows("https://gadaboo.ca")).toBe(true);
    expect(o.allows("https://gadaboo-git-claude-home-carousel-brady-e9fc.vercel.app")).toBe(true);
    expect(o.exact).toEqual(["https://gadaboo.ca"]);
  });

  it("keeps everyone else out", () => {
    const o = parseWebOrigins(`https://gadaboo.ca,${PREVIEW}`);
    for (const origin of [
      undefined,
      "",
      "https://evil.example",
      "http://gadaboo-git-x-brady-e9fc.vercel.app", // not https
      "https://gadaboo-git--brady-e9fc.vercel.app", // the * matches at least one character
      "https://gadaboo-git-x.evil-brady-e9fc.vercel.app", // the * never crosses a dot
      "https://gadaboo-git-x-brady-e9fc.vercel.app.evil.example", // anchored at the end
      "https://xgadaboo-git-x-brady-e9fc.vercel.app", // anchored at the start
      "https://gadaboo-git-x-brady-e9fc.vercel.app:8443",
      "https://GADABOO-git-x-brady-e9fc.vercel.app",
    ]) {
      expect(o.allows(origin), String(origin)).toBe(false);
    }
  });

  it("hands CORS the exact origins and a pattern", () => {
    const [exact, pattern] = parseWebOrigins(`https://gadaboo.ca,${PREVIEW}`).cors;
    expect(exact).toBe("https://gadaboo.ca");
    expect(pattern).toBeInstanceOf(RegExp);
  });

  it("refuses patterns that would let anyone's site in", () => {
    expect(patternProblem(PREVIEW)).toBeNull();
    expect(patternProblem("https://gadaboo-*.vercel.app")).toBeNull();
    for (const broad of [
      "https://*.vercel.app",
      "https://*",
      "https://gadaboo-*",
      "https://gadaboo-*.app",
      "https://app.*.vercel.app",
      "https://a-*-*-b.vercel.app",
      "http://gadaboo-*.vercel.app",
      "https://gadaboo-*.vercel.app/path",
      "https://gadaboo-*.vercel.app:443",
      "https://Gadaboo-*.vercel.app",
    ]) {
      expect(patternProblem(broad), broad).not.toBeNull();
    }
  });

  it("won't start with a pattern that is too broad", () => {
    const env = { APP_JWT_SECRET: "unit-test-secret-unit-test-secret-0123" };
    expect(() => loadConfig({ ...env, WEB_ORIGIN: "https://gadaboo.ca,https://*.vercel.app" })).toThrow(/WEB_ORIGIN/);
    expect(loadConfig({ ...env, WEB_ORIGIN: `https://gadaboo.ca,${PREVIEW}` }).WEB_ORIGIN).toContain(PREVIEW);
  });
});
