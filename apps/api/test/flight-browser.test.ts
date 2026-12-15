import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { browserFlightSearcher } from "../src/services/assistant/flights";

/**
 * The Gadaboo agent's Google Flights search in a real headless Chromium,
 * against a local page that mimics Google's result labels (tests never call
 * Google). Needs a Chrome or Chromium: FLIGHT_SEARCH_TEST_BROWSER, the one
 * `playwright-core install chromium` puts in its cache (CI does that), or one
 * in a usual place. In CI a missing browser fails the run instead of skipping it.
 * Time limits are loose: they catch a search that runs to its full timeout, not a slow runner.
 */
const CANDIDATES = [
  process.env.FLIGHT_SEARCH_TEST_BROWSER,
  chromium.executablePath(),
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
  "/opt/pw-browsers/chromium",
];
const browserPath = CANDIDATES.find((p): p is string => Boolean(p && existsSync(p)));

const result = (price: number) =>
  `<li><div aria-label="From ${price} Canadian dollars round trip total. Nonstop flight with ANA. Leaves Toronto Pearson International Airport at 3:00 PM on Saturday, May 8 and arrives at Haneda Airport at 5:30 PM on Sunday, May 9. Total duration 13 hr 30 min. Select flight"></div></li>`;
const PAGES: Record<string, string> = {
  // A "From …" control is there at once; the results arrive later, as on Google Flights.
  "/late-results": `<!doctype html><html><body><input aria-label="From Toronto"><ul id="r"></ul><script>setTimeout(() => { document.getElementById("r").innerHTML = '${result(980)}${result(1234)}'; }, 600);</script></body></html>`,
  // Never shows fares.
  "/never": `<!doctype html><html><body><input aria-label="From Toronto"></body></html>`,
  // Google's unusual-traffic page, as cloud servers often get.
  "/sorry/index": `<!doctype html><html><body><form id="captcha-form" action="index"><p>Our systems have detected unusual traffic.</p></form></body></html>`,
};

let server: Server;
let base = "";
const query = { from: "YYZ", to: "NRT", departDate: "2027-05-08", returnDate: "2027-05-26" };
const searcher = (path: string, timeoutMs: number, log?: (err: unknown) => void) =>
  browserFlightSearcher({ executablePath: browserPath!, timeoutMs, pageUrl: () => `${base}${path}`, log });

describe("Google Flights search in a browser", () => {
  beforeAll(async () => {
    server = createServer((req, res) => {
      res.setHeader("content-type", "text/html");
      res.end(PAGES[req.url ?? ""] ?? "<p>nothing</p>");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it("has a browser to run", () => {
    if (!browserPath && !process.env.CI) return; // Locally without a browser, the tests below say so and pass.
    expect(browserPath, `No Chrome or Chromium found; set FLIGHT_SEARCH_TEST_BROWSER. Looked in: ${CANDIDATES.filter(Boolean).join(", ")}`).toBeTruthy();
  });

  const withBrowser = browserPath ? it : it.skip;

  withBrowser("waits for priced flights, not the first \"From …\" label, and reads them", async () => {
    const errors: unknown[] = [];
    const found = await searcher("/late-results", 20_000, (e) => errors.push(e)).search(query);
    expect(errors).toEqual([]);
    expect(found.mode).toBe("browser");
    expect(found.flights.map((f) => f.priceCad)).toEqual([980, 1234]);
    expect(found.flights[0]).toMatchObject({ airlines: "ANA", stops: 0, arrives: "Haneda Airport at 5:30 PM on Sunday, May 9", duration: "13 hr 30 min" });
  });

  withBrowser("gives up after one deadline for the whole search and shares the link", async () => {
    const errors: unknown[] = [];
    const started = Date.now();
    const found = await searcher("/never", 2_500, (e) => errors.push(e)).search(query);
    const took = Date.now() - started;
    expect(found).toMatchObject({ mode: "link", flights: [] });
    expect(took).toBeLessThan(15_000);
    expect(String(errors[0])).toMatch(/took longer than 2500 ms/);
  });

  withBrowser("shares the link at once on Google's unusual-traffic page instead of waiting out the deadline", async () => {
    const errors: unknown[] = [];
    const started = Date.now();
    const found = await searcher("/sorry/index", 60_000, (e) => errors.push(e)).search(query);
    expect(found).toMatchObject({ mode: "link", flights: [] });
    expect(found.note).toMatch(/captcha/);
    expect(Date.now() - started).toBeLessThan(30_000);
    expect(String(errors[0])).toMatch(/unusual-traffic page/);
  });

  withBrowser("stops at once when the answer was already stopped", async () => {
    const stop = new AbortController();
    stop.abort(new Error("member stopped"));
    const started = Date.now();
    await expect(searcher("/never", 20_000).search(query, stop.signal)).rejects.toThrow("member stopped");
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  withBrowser("stops when the answer is stopped while the browser starts", async () => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(new Error("member stopped mid-launch")), 30);
    const started = Date.now();
    await expect(searcher("/never", 60_000).search(query, stop.signal)).rejects.toThrow("member stopped mid-launch");
    expect(Date.now() - started).toBeLessThan(15_000);
  });
});
