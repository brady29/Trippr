import { fileURLToPath } from "node:url";
import { defineConfig, devices, type Project } from "@playwright/test";
import e2e from "../playwright.config";
import { target } from "./target";

/**
 * User tests: journeys that use Trippr like a person on a laptop and a person
 * on a phone, with a screenshot after every step and a readable report.
 *
 *   pnpm usertest                                   # local throwaway stack, every journey
 *   USERTEST_URL=https://<deployment> pnpm usertest # a deployed copy, look-around journeys only
 *
 * See usertest/README.md.
 */

const projects: Project[] = [
  {
    name: "desktop",
    use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
  },
  {
    // Chromium with a phone's screen, touch, pixel density and user agent.
    name: "mobile",
    use: { ...devices["Pixel 7"] },
  },
];
if (process.env.USERTEST_WEBKIT === "1") {
  // Safari on an iPhone. Needs `playwright install webkit`.
  projects.push({ name: "mobile-safari", use: { ...devices["iPhone 15"] } });
}

/** The e2e servers' commands are written to run from apps/web. */
const WEB_DIR = fileURLToPath(new URL("..", import.meta.url));
const webServer = [e2e.webServer ?? []].flat().map((s) => ({ ...s, cwd: WEB_DIR }));

/** Report, screenshots and Playwright's own output, in apps/web/usertest-results. */
const RESULTS = fileURLToPath(new URL("../usertest-results", import.meta.url));

const only = process.env.USERTEST_DEVICES?.split(",").map((d) => d.trim());

export default defineConfig({
  testDir: ".",
  testMatch: /\.journey\.ts$/,
  outputDir: `${RESULTS}/artifacts`,
  // Local runs share one database, so one journey at a time. Remote journeys only look around.
  fullyParallel: false,
  workers: target.remote ? 2 : 1,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  reporter: [["list"], ["./reporter.ts", { outputFolder: RESULTS }]],
  metadata: { target: target.baseURL, mode: target.remote ? "remote" : "local" },
  use: {
    baseURL: target.baseURL,
    locale: "en-CA",
    timezoneId: "America/Toronto",
    actionTimeout: 15_000,
    navigationTimeout: 45_000,
    screenshot: "off",
    trace: process.env.USERTEST_TRACE === "1" ? "on" : "retain-on-failure",
    video: process.env.USERTEST_VIDEO === "1" ? "on" : "off",
  },
  projects: only ? projects.filter((p) => only.includes(p.name!)) : projects,
  // Local: start the same API (throwaway graph, local sign-in) and web app as the end-to-end tests.
  ...(target.remote ? {} : { webServer }),
});
