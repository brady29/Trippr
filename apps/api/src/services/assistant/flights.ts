import { existsSync } from "node:fs";

/**
 * Google Flights search for the Gadaboo agent, ported from the google-flights
 * agent skill (github.com/skillhq/flight-search, MIT). Like the skill, it
 * asks Google Flights in plain words through the `q` URL parameter and reads
 * the results from the page's accessibility labels; here a headless Chromium
 * driven by playwright-core stands in for the skill's agent-browser CLI.
 *
 * The browser is optional: without FLIGHT_SEARCH_BROWSER the tool still
 * returns the Google Flights link for the search, and the agent says so.
 * Results come from Google's page, not an API: the labels can change and
 * Google can show a consent page or block automated visits, so every failure
 * degrades to the link.
 */

export interface FlightQuery {
  /** Airport or city codes, or city names, as Google Flights reads them. */
  from: string;
  to: string;
  /** YYYY-MM-DD */
  departDate: string;
  returnDate?: string;
  adults?: number;
  cabin?: "economy" | "premium economy" | "business" | "first";
  nonstop?: boolean;
}

export interface FoundFlight {
  priceCad: number | null;
  /** "round trip" or "one way", as Google labels the price. */
  priceFor: string | null;
  airlines: string | null;
  stops: number | null;
  departs: string | null;
  arrives: string | null;
  duration: string | null;
  /** The whole label, for anything the fields miss. */
  summary: string;
}

export interface FlightSearchResult {
  /** Opens the same search on Google Flights. */
  url: string;
  /** "browser": results read from the page; "link": only the link (no browser here, or the page couldn't be read). */
  mode: "browser" | "link";
  flights: FoundFlight[];
  note: string;
}

export interface FlightSearcher {
  search(query: FlightQuery, signal?: AbortSignal): Promise<FlightSearchResult>;
  /** False when it only ever shares the link (no browser here). */
  live?: boolean;
}

/** "Flights from YYZ to NRT on 2027-05-12 returning 2027-05-26 for 2 adults in business class nonstop". */
export function flightQueryText(q: FlightQuery): string {
  const parts = [`Flights from ${q.from} to ${q.to} on ${q.departDate}`];
  if (q.returnDate) parts.push(`returning ${q.returnDate}`);
  else parts.push("one way");
  if (q.adults && q.adults > 1) parts.push(`for ${q.adults} adults`);
  if (q.cabin && q.cabin !== "economy") parts.push(`in ${q.cabin} class`);
  if (q.nonstop) parts.push("nonstop");
  return parts.join(" ");
}

export function googleFlightsUrl(q: FlightQuery): string {
  const params = new URLSearchParams({ q: flightQueryText(q), curr: "CAD", hl: "en", gl: "CA" });
  return `https://www.google.com/travel/flights?${params}`;
}

const MAX_FLIGHTS = 8;

/**
 * A result label is a priced flight ("From 980 Canadian dollars … flight …"),
 * not some other "From …" control such as the origin field. One definition,
 * used both here and in the page while waiting for results.
 */
const FLIGHT_LABEL = { start: String.raw`^From\b`, flight: String.raw`\bflight\b` } as const;

export function isFlightLabel(label: string | null | undefined): label is string {
  return Boolean(label && new RegExp(FLIGHT_LABEL.start, "i").test(label) && new RegExp(FLIGHT_LABEL.flight, "i").test(label));
}

/** The same test as page code (a string: the API is not compiled with the browser's types). */
const IS_FLIGHT_LABEL_IN_PAGE = `(label) => Boolean(label && new RegExp(${JSON.stringify(FLIGHT_LABEL.start)}, "i").test(label) && new RegExp(${JSON.stringify(FLIGHT_LABEL.flight)}, "i").test(label))`;

/**
 * Reads one result's accessibility label, such as "From 1,234 Canadian dollars
 * round trip total. 1 stop flight with Air Canada. Leaves Toronto Pearson
 * International Airport at 7:00 PM on Tuesday, May 12 and arrives at Narita
 * International Airport at 4:15 PM on Wednesday, May 13. Total duration 15 hr 15 min."
 * Returns null for labels that aren't a flight.
 */
export function parseFlightLabel(label: string): FoundFlight | null {
  const text = label.replace(/\s+/g, " ").trim();
  if (!isFlightLabel(text)) return null;
  const price = /From ([\d,.]+) (?:Canadian dollars|CAD|C\$)\s*(round trip|one way)?/i.exec(text) ?? /From C?\$([\d,.]+)\s*(round trip|one way)?/i.exec(text);
  const stopsMatch = /\b(Nonstop|(\d+) stops?) flight\b/i.exec(text);
  // Sentences end at a full stop before the label's next part, so names like "St. John's" stay whole.
  const airlines = /flight with (.+?)\.(?= Leaves\b| Operated\b| Total duration\b|\s*$)/i.exec(text);
  const leaves = /Leaves (.+?) and arrives/i.exec(text);
  // The arrival ends with its day ("… on Sunday, May 9"); without one, at the label's next known part.
  const arrives =
    /arrives (?:at )?(.+? on [A-Z][a-z]+day, [A-Z][a-z]+ \d{1,2})(?=[.,]|\s|$)/.exec(text) ??
    /arrives (?:at )?(.+?)\.(?= Total duration\b| Layover\b| Select flight\b|\s*$)/i.exec(text);
  const duration = /Total duration ([^.]+)/i.exec(text);
  return {
    priceCad: price ? Math.round(Number(price[1]!.replace(/,/g, ""))) : null,
    priceFor: price?.[2]?.toLowerCase() ?? null,
    airlines: airlines?.[1]?.trim() ?? null,
    stops: stopsMatch ? (stopsMatch[1]!.toLowerCase() === "nonstop" ? 0 : Number(stopsMatch[2])) : null,
    departs: leaves?.[1]?.trim() ?? null,
    arrives: arrives?.[1]?.trim() ?? null,
    duration: duration?.[1]?.trim() ?? null,
    summary: text.replace(/\s*Select flight\.?$/i, "").slice(0, 400),
  };
}

/** Distinct flights from the page's labels, in page order (Google lists its best picks first). */
export function flightsFromLabels(labels: string[]): FoundFlight[] {
  const seen = new Set<string>();
  const out: FoundFlight[] = [];
  for (const label of labels) {
    const flight = parseFlightLabel(label);
    if (!flight || seen.has(flight.summary)) continue;
    seen.add(flight.summary);
    out.push(flight);
    if (out.length >= MAX_FLIGHTS) break;
  }
  return out;
}

const LINK_NOTE = "Live fares weren't read here. Share the Google Flights link so the member can see fares, or use web search for typical prices.";

/** The link only: when no browser is set up. */
export function linkOnlyFlightSearcher(): FlightSearcher {
  return {
    live: false,
    async search(query) {
      return { url: googleFlightsUrl(query), mode: "link", flights: [], note: LINK_NOTE };
    },
  };
}

interface BrowserOptions {
  /** Chromium or Chrome to run. */
  executablePath: string;
  timeoutMs: number;
  log?: (err: unknown) => void;
  /** Tests point the search at a local page instead of Google Flights. */
  pageUrl?: (query: FlightQuery) => string;
}

/** The labels Google Flights puts on its results, read in the page. */
const RESULT_LABELS = '[aria-label^="From "]';

/**
 * Google's "unusual traffic" page (google.com/sorry/…) or a captcha, which
 * cloud servers are often sent to. It never shows fares, so it ends the wait.
 */
export const BLOCKED_PAGE = { path: "/sorry/", selector: '#captcha-form, form[action*="/sorry/"]' } as const;

/** Page code: "results" once a priced flight shows, "blocked" on Google's block page, else false (keep waiting). */
const RESULTS_OR_BLOCKED = `(() => {
  if (location.pathname.includes(${JSON.stringify(BLOCKED_PAGE.path)}) || document.querySelector(${JSON.stringify(BLOCKED_PAGE.selector)})) return "blocked";
  return [...document.querySelectorAll(${JSON.stringify(RESULT_LABELS)})].some((el) => (${IS_FLIGHT_LABEL_IN_PAGE})(el.getAttribute("aria-label"))) ? "results" : false;
})()`;

/**
 * Reads Google Flights in a headless Chromium, one page per search. The
 * whole search, browser start included, has `timeoutMs`; stopping the answer
 * stops it at any point.
 */
export function browserFlightSearcher(options: BrowserOptions): FlightSearcher {
  return {
    async search(query, signal) {
      const url = googleFlightsUrl(query);
      const fallback = (note: string): FlightSearchResult => ({ url, mode: "link", flights: [], note });
      // One deadline for the whole search, also tripped when the member stops the answer.
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(new Error(`Google Flights took longer than ${options.timeoutMs} ms`)), options.timeoutMs);
      const onStop = () => stop.abort(signal?.reason);
      if (signal?.aborted) onStop();
      else signal?.addEventListener("abort", onStop, { once: true });
      let browser: { close(): Promise<void> } | null = null;
      stop.signal.addEventListener("abort", () => void browser?.close().catch(() => {}), { once: true });
      const check = () => {
        if (stop.signal.aborted) throw stop.signal.reason instanceof Error ? stop.signal.reason : new Error("Stopped");
      };
      try {
        check();
        const { chromium } = await import("playwright-core");
        const launched = await chromium.launch({
          executablePath: options.executablePath,
          headless: true,
          timeout: options.timeoutMs,
          args: ["--no-sandbox", "--disable-dev-shm-usage"],
        });
        browser = launched;
        // Stopped or out of time while the browser started: its close was a no-op then, so stop here.
        check();
        const page = await launched.newPage({ locale: "en-CA" });
        page.setDefaultTimeout(options.timeoutMs);
        await page.goto(options.pageUrl?.(query) ?? url, { waitUntil: "domcontentloaded" });
        check();
        // Google's cookie consent page, in regions that show one.
        if (page.url().includes("consent.")) {
          const button = page.getByRole("button", { name: /reject all|accept all/i }).first();
          if (await button.count()) {
            await button.click();
            // The consent URL carries the flights URL in its query, so wait for the host to change, not for the path.
            await page.waitForURL((u) => !u.hostname.startsWith("consent."));
          }
        }
        // Results load after the page: wait for a priced flight label, as the skill waits for its snapshot,
        // or for Google's block page, which would otherwise hold the answer up until the deadline.
        const outcome = await (await page.waitForFunction(RESULTS_OR_BLOCKED)).jsonValue();
        if (outcome === "blocked") {
          options.log?.(new Error(`Google Flights showed its unusual-traffic page (${page.url().split("?")[0]})`));
          return fallback(`Google Flights asked for a captcha, so fares weren't read. ${LINK_NOTE}`);
        }
        const labels = await page.$$eval(RESULT_LABELS, (els) => els.map((el) => el.getAttribute("aria-label") ?? ""));
        const flights = flightsFromLabels(labels.filter(isFlightLabel));
        if (!flights.length) return fallback(`Google Flights showed no fares that could be read. ${LINK_NOTE}`);
        return {
          url,
          mode: "browser",
          flights,
          note: "Fares read from Google Flights just now, per the search, in CAD. They change often: say they're a snapshot and share the link to book.",
        };
      } catch (err) {
        if (signal?.aborted) throw err;
        // Past the deadline, the step that failed only saw the browser close: log why it closed.
        options.log?.(stop.signal.aborted ? stop.signal.reason : err);
        return fallback(`Google Flights couldn't be read just now. ${LINK_NOTE}`);
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onStop);
        await browser?.close().catch(() => {});
      }
    },
  };
}

/** Marks a search turned away because another was running; a symbol, so the model never sees it. */
const TURNED_AWAY = Symbol("turned away");

/**
 * One browser at a time: Chromium takes a few hundred MB, and the API runs in
 * a small container. A search that arrives while another runs gets the link.
 */
export function oneAtATime(searcher: FlightSearcher): FlightSearcher {
  let busy = false;
  return {
    live: searcher.live,
    async search(query, signal) {
      if (busy) {
        const result: FlightSearchResult = { url: googleFlightsUrl(query), mode: "link", flights: [], note: `Another flight search is running. ${LINK_NOTE}` };
        return Object.assign(result, { [TURNED_AWAY]: true });
      }
      busy = true;
      try {
        return await searcher.search(query, signal);
      } finally {
        busy = false;
      }
    },
  };
}

/** Browser searches one answer may run; past this, a search shares the link at once. */
export const MAX_BROWSER_SEARCHES_PER_ANSWER = 3;

/**
 * Caps the slow searches in one answer: each can take the whole timeout, and a
 * model comparing many dates would otherwise hold the answer up for minutes.
 * Only searches that ran a browser count; one turned away because another was
 * running does not. Make one per answer.
 */
export function limitSearches(searcher: FlightSearcher, max = MAX_BROWSER_SEARCHES_PER_ANSWER): FlightSearcher {
  // Link-only searches are instant: nothing to cap.
  if (searcher.live === false) return searcher;
  let used = 0;
  return {
    live: searcher.live,
    async search(query, signal) {
      if (used >= max) {
        return { url: googleFlightsUrl(query), mode: "link", flights: [], note: `That's ${max} live fare searches for this question. ${LINK_NOTE}` };
      }
      const result = await searcher.search(query, signal);
      if (!(TURNED_AWAY in result)) used++;
      return result;
    },
  };
}

export function createFlightSearcher(
  config: { FLIGHT_SEARCH_BROWSER?: string; FLIGHT_SEARCH_TIMEOUT_MS: number },
  log?: (err: unknown) => void,
  exists: (path: string) => boolean = existsSync,
): FlightSearcher {
  const path = config.FLIGHT_SEARCH_BROWSER;
  if (!path) return linkOnlyFlightSearcher();
  // The image sets the path; an image built without Chromium shares the link instead of failing every search.
  if (!exists(path)) {
    log?.(new Error(`FLIGHT_SEARCH_BROWSER is ${path}, but there is no browser there; Google Flights search shares links only.`));
    return linkOnlyFlightSearcher();
  }
  return oneAtATime(browserFlightSearcher({ executablePath: path, timeoutMs: config.FLIGHT_SEARCH_TIMEOUT_MS, log }));
}
