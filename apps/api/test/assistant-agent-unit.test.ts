import type { Hub, RouteView } from "@gadaboo/contracts";
import { describe, expect, it } from "vitest";
import { diffFor, trimRows, type DiffFacts } from "../src/services/assistant/diff";
import { createFlightSearcher, flightQueryText, isFlightLabel, flightsFromLabels, googleFlightsUrl, limitSearches, linkOnlyFlightSearcher, oneAtATime, parseFlightLabel, type FlightSearchResult } from "../src/services/assistant/flights";
import { AppError } from "../src/errors";
import { isUnexpectedToolFailure } from "../src/services/assistant/service";
import { prepareTool, toolDefinitions, ToolError, type ToolContext } from "../src/services/assistant/tools";

// The Gadaboo agent's pure parts: before/after views and the Google Flights search.
// No database, so this file also runs without Docker
// (pnpm --filter @gadaboo/api exec vitest run test/assistant-agent-unit.test.ts).

const tokyo = { code: "TYO", name: "Tokyo", lat: 35.68, lon: 139.76, countryIso: "JP", countryName: "Japan", tz: "Asia/Tokyo" };
const osaka = { code: "OSA", name: "Osaka", lat: 34.69, lon: 135.5, countryIso: "JP", countryName: "Japan", tz: "Asia/Tokyo" };

const view = {
  route: { id: "route-main", tripId: "asia-2027", name: "Main", tags: [], isCurrent: true, version: 7, createdAt: "2026-01-01" },
  trip: { id: "asia-2027", name: "Asia 2027", startDate: "2027-05-09", travellers: 2 },
  role: "editor",
  stops: [
    {
      id: "stop-tyo",
      order: 0,
      nights: 4,
      arrive: "2027-05-09",
      depart: "2027-05-13",
      city: tokyo,
      country: { iso: "JP", name: "Japan" },
      planned: [
        { id: "act-sky", title: "Shibuya Sky", day: 2, startTime: "18:30", durationMin: 90 },
        { id: "act-fish", title: "Toyosu market", day: 1, startTime: "07:00", durationMin: 120 },
      ],
      legs: [],
      stays: [],
    },
    {
      id: "stop-osa",
      order: 1,
      nights: 3,
      arrive: "2027-05-13",
      depart: "2027-05-16",
      city: osaka,
      country: { iso: "JP", name: "Japan" },
      planned: [],
      legs: [
        {
          id: "leg-1",
          seq: 0,
          mode: "hsr",
          from: { kind: "station", id: "stn-tokyo", name: "Tokyo" },
          to: { kind: "station", id: "stn-shin-osaka", name: "Shin-Osaka" },
          number: "Nozomi 1",
          departAt: "2027-05-13T08:00+09:00",
          status: "idea",
        },
      ],
      stays: [],
    },
  ],
} as unknown as RouteView;

const hub = (id: string, kind: Hub["kind"], name: string, code: string | null = null): Hub => ({ id, kind, name, code, cityCode: "X", cityName: "X", lat: 0, lon: 0 });

const facts: DiffFacts = {
  view,
  activities: [
    { id: "act-sky", title: "Shibuya Sky", cityCode: "TYO" },
    { id: "act-fish", title: "Toyosu market", cityCode: "TYO" },
    { id: "act-ramen", title: "Ichiran ramen", cityCode: "TYO" },
    { id: "act-castle", title: "Osaka Castle", cityCode: "OSA" },
  ],
  cities: new Map([
    ["KYO", { code: "KYO", name: "Kyoto" }],
    ["TYO", { code: "TYO", name: "Tokyo" }],
  ]),
  hubs: new Map([
    ["hub:HND", hub("HND", "airport", "Haneda", "HND")],
    ["hub:KIX", hub("KIX", "airport", "Kansai", "KIX")],
  ]),
};

describe("before/after views", () => {
  it("shows every stop's dates moving when nights change, and the day home", () => {
    const diff = diffFor({ kind: "set_nights", stopId: "stop-tyo", nights: 5 }, facts)!;
    expect(diff.title).toBe("Route stops · Main");
    expect(diff.rows).toEqual([
      { before: "Tokyo · May 9 – May 13 · 4 nights", after: "Tokyo · May 9 – May 14 · 5 nights" },
      { before: "Osaka · May 13 – May 16 · 3 nights", after: "Osaka · May 14 – May 17 · 3 nights" },
      { before: "Home · May 16", after: "Home · May 17" },
    ]);
  });

  it("shows a new stop as an added line in its place", () => {
    const diff = diffFor({ kind: "add_stop", cityCode: "KYO", afterStopId: "stop-tyo", nights: 2 }, facts)!;
    expect(diff.rows[1]).toEqual({ before: null, after: "Kyoto · May 13 – May 15 · 2 nights" });
    expect(diff.rows[2]).toEqual({ before: "Osaka · May 13 – May 16 · 3 nights", after: "Osaka · May 15 – May 18 · 3 nights" });
  });

  it("shows a planned activity moving within the stop's plan, in day order", () => {
    const diff = diffFor({ kind: "plan_activity", stopId: "stop-tyo", activityId: "act-sky", day: 3, startTime: "19:00" }, facts)!;
    expect(diff.title).toBe("Planned in Tokyo");
    expect(diff.rows).toEqual([
      { before: "Toyosu market · day 1, 07:00, 120 min", after: "Toyosu market · day 1, 07:00, 120 min" },
      { before: "Shibuya Sky · day 2, 18:30, 90 min", after: "Shibuya Sky · day 3, 19:00, 90 min" },
    ]);
  });

  it("shows a newly planned activity as added", () => {
    const diff = diffFor({ kind: "plan_activity", stopId: "stop-tyo", activityId: "act-ramen", day: 1, startTime: "12:00" }, facts)!;
    expect(diff.rows.find((r) => r.before === null)).toEqual({ before: null, after: "Ichiran ramen · day 1, 12:00" });
  });

  it("shows a new idea next to the city's other ideas", () => {
    const diff = diffFor({ kind: "add_activity", cityCode: "TYO", title: "teamLab Planets", tags: [], note: null, url: null }, facts)!;
    expect(diff.title).toBe("Tokyo ideas");
    expect(diff.rows.at(-1)).toEqual({ before: null, after: "teamLab Planets" });
    expect(diff.rows.filter((r) => r.before !== null)).toHaveLength(3);
  });

  it("shows a new ticket after the stop's existing ones", () => {
    const diff = diffFor(
      {
        kind: "add_leg",
        stopId: "stop-osa",
        mode: "flight",
        from: { kind: "airport", id: "HND" },
        to: { kind: "airport", id: "KIX" },
        operator: null,
        number: "NH 21",
        departAt: "2027-05-13T09:30+09:00",
        arriveAt: null,
        status: "idea",
      },
      facts,
    )!;
    expect(diff.title).toBe("Getting to Osaka");
    expect(diff.rows).toEqual([
      { before: "high-speed train Tokyo → Shin-Osaka · Nozomi 1 · May 13 08:00 · idea", after: "high-speed train Tokyo → Shin-Osaka · Nozomi 1 · May 13 08:00 · idea" },
      { before: null, after: "flight Haneda (HND) → Kansai (KIX) · NH 21 · May 13 09:30 · idea" },
    ]);
  });

  it("keeps a few unchanged lines around a change and counts the rest", () => {
    const rows = Array.from({ length: 12 }, (_x, i) => ({ before: `s${i}`, after: i === 10 ? "changed" : `s${i}` }));
    const trimmed = trimRows(rows, "stop");
    expect(trimmed.rows.map((r) => r.before)).toEqual(["s7", "s8", "s9", "s10", "s11"]);
    expect(trimmed.more).toBe("7 stops unchanged");
  });
});

describe("Google Flights search", () => {
  const query = { from: "YYZ", to: "NRT", departDate: "2027-05-08", returnDate: "2027-05-26", adults: 2, cabin: "business" as const, nonstop: true };

  it("asks in plain words through q, in CAD and English", () => {
    expect(flightQueryText(query)).toBe("Flights from YYZ to NRT on 2027-05-08 returning 2027-05-26 for 2 adults in business class nonstop");
    expect(flightQueryText({ from: "YYZ", to: "NRT", departDate: "2027-05-08" })).toBe("Flights from YYZ to NRT on 2027-05-08 one way");
    const url = new URL(googleFlightsUrl(query));
    expect(url.origin + url.pathname).toBe("https://www.google.com/travel/flights");
    expect(url.searchParams.get("q")).toBe(flightQueryText(query));
    expect(url.searchParams.get("curr")).toBe("CAD");
  });

  const label =
    "From 1,234 Canadian dollars round trip total. 1 stop flight with Air Canada and ANA. Leaves Toronto Pearson International Airport at 1:10 PM on Saturday, May 8 and arrives at Narita International Airport at 4:15 PM on Sunday, May 9. Total duration 15 hr 5 min. Layover (1 of 1) is a 1 hr 30 min layover at Vancouver International Airport in Vancouver. Select flight";

  it("reads a result's accessibility label", () => {
    expect(parseFlightLabel(label)).toEqual({
      priceCad: 1234,
      priceFor: "round trip",
      airlines: "Air Canada and ANA",
      stops: 1,
      departs: "Toronto Pearson International Airport at 1:10 PM on Saturday, May 8",
      arrives: "Narita International Airport at 4:15 PM on Sunday, May 9",
      duration: "15 hr 5 min",
      summary: expect.stringContaining("Layover (1 of 1)"),
    });
    expect(parseFlightLabel(label)!.summary).not.toMatch(/Select flight/);
    expect(parseFlightLabel("Nonstop flight with WestJet. From 410 Canadian dollars.")).toBeNull();
    expect(parseFlightLabel("From 410 Canadian dollars one way. Nonstop flight with WestJet.")).toMatchObject({ priceCad: 410, priceFor: "one way", stops: 0, airlines: "WestJet" });
  });

  it("keeps names with a full stop in them whole", () => {
    const flight = parseFlightLabel(
      "From 610 Canadian dollars one way. Nonstop flight with Air Canada. Leaves Toronto Pearson International Airport at 8:00 AM on Friday, May 7 and arrives at St. John's International Airport at 11:30 AM on Friday, May 7. Total duration 2 hr 30 min. Select flight",
    );
    expect(flight).toMatchObject({ airlines: "Air Canada", arrives: "St. John's International Airport at 11:30 AM on Friday, May 7", duration: "2 hr 30 min" });
  });

  it("ends the arrival at its day, even when Google adds a sentence after it", () => {
    const flight = parseFlightLabel(
      "From 980 Canadian dollars round trip total. Nonstop flight with ANA. Leaves Toronto Pearson International Airport at 3:00 PM on Saturday, May 8 and arrives at Haneda Airport at 5:30 PM on Sunday, May 9. This price does not include overhead bin access. Total duration 13 hr 30 min.",
    );
    expect(flight!.arrives).toBe("Haneda Airport at 5:30 PM on Sunday, May 9");
  });

  it("tells flight labels from other \"From …\" labels", () => {
    expect(isFlightLabel("From 980 Canadian dollars. Nonstop flight with ANA.")).toBe(true);
    expect(isFlightLabel("From Toronto")).toBe(false);
    expect(isFlightLabel("Flights from Toronto")).toBe(false);
    expect(isFlightLabel(null)).toBe(false);
  });

  it("skips labels that aren't flights and repeats, and keeps at most 8", () => {
    const labels = ["From Toronto", label, label, ...Array.from({ length: 12 }, (_x, i) => `From ${500 + i} Canadian dollars one way. Nonstop flight with WestJet.`)];
    const flights = flightsFromLabels(labels);
    expect(flights).toHaveLength(8);
    expect(flights[0]!.priceCad).toBe(1234);
    expect(flights[1]!.priceCad).toBe(500);
  });

  it("returns the link alone when no browser is set up", async () => {
    const result = await linkOnlyFlightSearcher().search(query);
    expect(result).toMatchObject({ mode: "link", flights: [], url: googleFlightsUrl(query) });
    expect(result.note).toMatch(/link/);
  });

  it("shares links only when the configured browser isn't there", async () => {
    const logged: unknown[] = [];
    const searcher = createFlightSearcher({ FLIGHT_SEARCH_BROWSER: "/nope/chromium", FLIGHT_SEARCH_TIMEOUT_MS: 5000 }, (e) => logged.push(e), () => false);
    expect((await searcher.search(query)).mode).toBe("link");
    expect(String(logged[0])).toMatch(/no browser there/);
  });

  it("runs one browser search at a time and gives the link to the rest", async () => {
    let release!: () => void;
    const slow = oneAtATime({
      search: (q) =>
        new Promise<FlightSearchResult>((resolve) => {
          release = () => resolve({ url: googleFlightsUrl(q), mode: "browser", flights: [], note: "" });
        }),
    });
    const first = slow.search(query);
    const second = await slow.search(query);
    expect(second.mode).toBe("link");
    expect(second.note).toMatch(/Another flight search/);
    release();
    expect((await first).mode).toBe("browser");
    // Free again once the first is done.
    const third = slow.search(query);
    release();
    expect((await third).mode).toBe("browser");
  });

  it("is one of the agent's tools, labelled with codes in capitals and city names as written", () => {
    expect(toolDefinitions().map((t) => t.name)).toContain("search_flights");
    const ctx = {} as ToolContext;
    expect(prepareTool("search_flights", { from: "yyz", to: "nrt", departDate: "2027-05-08" }, ctx).label).toBe("Searching Google Flights YYZ → NRT…");
    expect(prepareTool("search_flights", { from: "Toronto", to: "Tokyo", departDate: "2027-05-08" }, ctx).label).toBe("Searching Google Flights Toronto → Tokyo…");
  });
});

describe("tool failure warnings", () => {
  it("warns about an unexpected error, but not about bad input or a lookup the member stopped", () => {
    const running = new AbortController().signal;
    const stopped = AbortSignal.abort();
    expect(isUnexpectedToolFailure(new Error("browser crashed"), running)).toBe(true);
    expect(isUnexpectedToolFailure(new Error("browser has been closed"), stopped)).toBe(false);
    expect(isUnexpectedToolFailure(new ToolError("bad dates"), running)).toBe(false);
    expect(isUnexpectedToolFailure(new AppError(404, "not_found", "No such stop"), running)).toBe(false);
  });
});

describe("live fare searches per answer", () => {
  it("runs the first few and shares only the link after that", async () => {
    let ran = 0;
    const live = { search: async () => (ran++, { url: "u", mode: "browser" as const, flights: [], note: "live" }) };
    const perAnswer = limitSearches(live, 2);
    const query = { from: "YYZ", to: "NRT", departDate: "2027-05-08" };
    const modes = [];
    for (let i = 0; i < 4; i++) modes.push((await perAnswer.search(query)).mode);
    expect(modes).toEqual(["browser", "browser", "link", "link"]);
    expect(ran).toBe(2);
    // A new answer gets its own allowance.
    expect((await limitSearches(live, 2).search(query)).mode).toBe("browser");
  });

  it("doesn't count searches turned away because another was running, nor cap a link-only searcher", async () => {
    const query = { from: "YYZ", to: "NRT", departDate: "2027-05-08" };
    let release = () => {};
    const slow = { search: () => new Promise<FlightSearchResult>((done) => (release = () => done({ url: "u", mode: "browser", flights: [], note: "live" }))) };
    const shared = oneAtATime(slow);
    const first = shared.search(query);
    const perAnswer = limitSearches(shared, 1);
    expect((await perAnswer.search(query)).note).toMatch(/^Another flight search is running/);
    release();
    await first;
    // The turned-away search didn't use the one allowed: this one runs.
    const second = perAnswer.search(query);
    release();
    expect((await second).mode).toBe("browser");

    const linkOnly = linkOnlyFlightSearcher();
    expect(limitSearches(linkOnly, 1)).toBe(linkOnly);
  });
});
