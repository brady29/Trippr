import { placeKeywords } from "@gadaboo/rules";
import { describe, expect, it } from "vitest";
import { createOpenverse, licenceName, OpenverseBusyError, openverseItem, parseOpenverse, pickOpenverse } from "../src/services/media/openverse";
import { lookUpMediaResult, mediaKey, topUpMedia } from "../src/services/media/service";

/** One result, shaped like api.openverse.org/v1/images/ answered on 2026-12-05. */
const result = (over: Record<string, unknown> = {}) => ({
  id: "320cceaa-9c5f-49bc-949d-6d44013732bb",
  title: "Senso-Ji, Tokyo",
  foreign_landing_url: "https://www.flickr.com/photos/22974618@N00/54376698008",
  url: "https://live.staticflickr.com/65535/54376698008_b7a3c3737f_b.jpg",
  creator: "Sergiy Galyonkin",
  license: "by-sa",
  license_version: "2.0",
  license_url: "https://creativecommons.org/licenses/by-sa/2.0/",
  provider: "flickr",
  source: "flickr",
  category: "photograph",
  tags: [{ name: "asakusa" }, { name: "asia" }],
  mature: false,
  height: 1024,
  width: 708,
  ...over,
});

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

describe("reading Openverse", () => {
  it("reads a search answer, and leaves out results it can't show or credit", () => {
    const hits = parseOpenverse({
      results: [result(), result({ url: null }), result({ foreign_landing_url: "javascript:alert(1)" }), result({ mature: true }), result({ license: null }), "junk"],
    });
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ title: "Senso-Ji, Tokyo", creator: "Sergiy Galyonkin", licence: "by-sa", licenceVersion: "2.0", source: "flickr", width: 708, height: 1024, tags: ["asakusa", "asia"] });
    expect(parseOpenverse({})).toEqual([]);
    expect(parseOpenverse(null)).toEqual([]);
  });

  it("writes licences the way people do", () => {
    expect(licenceName("by-nc-sa", "2.0")).toBe("CC BY-NC-SA 2.0");
    expect(licenceName("cc0", "1.0")).toBe("CC0 1.0");
    expect(licenceName("pdm", "1.0")).toBe("Public domain");
    expect(licenceName("by", null)).toBe("CC BY");
  });

  it("credits the photographer and links to the photo's own page", () => {
    expect(openverseItem(parseOpenverse({ results: [result()] })[0]!)).toEqual({
      kind: "image",
      url: "https://live.staticflickr.com/65535/54376698008_b7a3c3737f_b.jpg",
      width: 708,
      height: 1024,
      credit: { author: "Sergiy Galyonkin", licence: "CC BY-SA 2.0", licenceUrl: "https://creativecommons.org/licenses/by-sa/2.0/", sourceUrl: "https://www.flickr.com/photos/22974618@N00/54376698008", source: "Flickr" },
    });
  });

  it("keeps photos that name the place, one per burst, title matches first, and never a no-derivatives licence", () => {
    const hits = parseOpenverse({
      results: [
        result({ title: "Tokyo street at night", foreign_landing_url: "https://www.flickr.com/photos/a/1", tags: [{ name: "sensoji" }, { name: "temple" }] }),
        result({ title: "IMG 4411", foreign_landing_url: "https://www.flickr.com/photos/a/2", tags: [{ name: "senso-ji" }, { name: "temple" }] }),
        result({ title: "Senso-ji 1", foreign_landing_url: "https://www.flickr.com/photos/a/3" }),
        result({ title: "Senso-ji 2", foreign_landing_url: "https://www.flickr.com/photos/a/4" }),
        result({ title: "Senso-ji gate", license: "by-nd", foreign_landing_url: "https://www.flickr.com/photos/a/5" }),
        result({ title: "Senso-ji thumbnail", width: 320, height: 240, foreign_landing_url: "https://www.flickr.com/photos/a/6" }),
        result({ title: "Senso-ji panorama", width: 4000, height: 800, foreign_landing_url: "https://www.flickr.com/photos/a/7" }),
        result({ title: "Senso-ji", creator: "Someone else", foreign_landing_url: "https://www.flickr.com/photos/b/8" }),
      ],
    });
    const keywords = placeKeywords("Senso-ji", "Tokyo");
    const picked = pickOpenverse(hits, keywords, 5).map((h) => h.landingUrl.split("/").pop());
    // Named in the title first (one of the burst of two, and the other photographer's), then the one named only by its tags.
    expect(picked).toEqual(["3", "8", "2"]);
    expect(pickOpenverse(hits, [], 5)).toEqual([]);
    expect(pickOpenverse(hits, keywords, 1)).toHaveLength(1);
  });
});

describe("searching Openverse", () => {
  it("asks for photographs under licences that allow showing them, without Wikimedia's own", async () => {
    const urls: string[] = [];
    const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
      urls.push(String(input));
      expect((init?.headers as Record<string, string>)["user-agent"]).toBe("Gadaboo test");
      expect((init?.headers as Record<string, string>).authorization).toBeUndefined();
      return json({ results: [result()] });
    }) as unknown as typeof fetch;
    const hits = await createOpenverse({ fetchImpl, userAgent: "Gadaboo test" }).search("Senso-ji Tokyo");
    expect(hits).toHaveLength(1);
    const url = new URL(urls[0]!);
    expect(url.origin + url.pathname).toBe("https://api.openverse.org/v1/images/");
    expect(Object.fromEntries(url.searchParams)).toEqual({ q: "Senso-ji Tokyo", license: "by,by-sa,cc0,pdm,by-nc,by-nc-sa", excluded_source: "wikimedia", category: "photograph", page_size: "20" });
  });

  it("after a 'slow down' it stops asking until the wait is over", async () => {
    let calls = 0;
    let clock = 1_000_000;
    const fetchImpl = (async () => {
      calls++;
      return calls === 1 ? json({ detail: "Request was throttled." }, 429, { "retry-after": "120" }) : json({ results: [result()] });
    }) as unknown as typeof fetch;
    const ov = createOpenverse({ fetchImpl, userAgent: "t", now: () => clock });
    await expect(ov.search("a")).rejects.toBeInstanceOf(OpenverseBusyError);
    await expect(ov.search("a")).rejects.toBeInstanceOf(OpenverseBusyError);
    expect(calls).toBe(1);
    clock += 121_000;
    expect(await ov.search("a")).toHaveLength(1);
    expect(calls).toBe(2);
  });

  it("with an id and secret it signs in once and sends the token", async () => {
    const seen: { url: string; auth?: string; body?: string }[] = [];
    const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
      seen.push({ url: String(input), auth: (init?.headers as Record<string, string>).authorization, body: init?.body as string | undefined });
      return String(input).includes("/auth_tokens/token/") ? json({ access_token: "tok-1", expires_in: 43200 }) : json({ results: [] });
    }) as unknown as typeof fetch;
    const ov = createOpenverse({ fetchImpl, userAgent: "t", clientId: "client-id-1", clientSecret: "client-secret-1" });
    await ov.search("a");
    await ov.search("b");
    expect(seen.map((s) => new URL(s.url).pathname)).toEqual(["/v1/auth_tokens/token/", "/v1/images/", "/v1/images/"]);
    expect(seen[0]!.body).toBe("grant_type=client_credentials&client_id=client-id-1&client_secret=client-secret-1");
    expect(seen[1]!.auth).toBe("Bearer tok-1");
  });
});

describe("Openverse on a card", () => {
  const place = { id: "a9", title: "Senso-ji", url: null, lat: null, lon: null, wikidataQid: null, category: "temple", cityName: "Tokyo" };
  /** Commons finds nothing; everything else is unreachable. */
  const emptyCommons = (async () => json({ query: { pages: [] } })) as unknown as typeof fetch;
  const openverse = (results: unknown[]) => createOpenverse({ fetchImpl: (async () => json({ results })) as unknown as typeof fetch, userAgent: "t" });

  it("fills a card Wikimedia has nothing for", async () => {
    const { items, failed } = await lookUpMediaResult({ fetchImpl: emptyCommons, userAgent: "t", openverse: openverse([result(), result({ title: "Asakusa street", foreign_landing_url: "https://www.flickr.com/photos/x/2" })]) }, place);
    expect(failed).toBe(false);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "image", credit: { source: "Flickr", licence: "CC BY-SA 2.0" } });
  });

  it("says so when Openverse couldn't be asked, so the card is tried again soon", async () => {
    const busy = createOpenverse({ fetchImpl: (async () => json({}, 429)) as unknown as typeof fetch, userAgent: "t" });
    const { items, failed } = await lookUpMediaResult({ fetchImpl: emptyCommons, userAgent: "t", openverse: busy }, place);
    expect(items).toEqual([]);
    expect(failed).toBe(true);
  });

  it("tops up a card that was looked up before, keeping what it had and adding no duplicates", async () => {
    const had = [openverseItem(parseOpenverse({ results: [result()] })[0]!)];
    const more = openverse([result(), result({ title: "Senso-ji lantern", creator: "Other", foreign_landing_url: "https://www.flickr.com/photos/x/3" })]);
    const items = await topUpMedia({ fetchImpl: emptyCommons, userAgent: "t", openverse: more }, place, had);
    expect(items!.map((i) => i.credit.sourceUrl)).toEqual(["https://www.flickr.com/photos/22974618@N00/54376698008", "https://www.flickr.com/photos/x/3"]);
    // A card with three photos already is left alone, and a failed ask gives nothing to save.
    const full = [1, 2, 3].map((n) => ({ ...had[0]!, credit: { ...had[0]!.credit, sourceUrl: `https://example.org/${n}` } }));
    expect(await topUpMedia({ fetchImpl: emptyCommons, userAgent: "t", openverse: more }, place, full)).toEqual(full);
    const busy = createOpenverse({ fetchImpl: (async () => json({}, 429)) as unknown as typeof fetch, userAgent: "t" });
    expect(await topUpMedia({ fetchImpl: emptyCommons, userAgent: "t", openverse: busy }, place, had)).toBeNull();
  });

  it("marks the lookup's key, so cards looked up without Openverse are only topped up", () => {
    expect(mediaKey(place, false, true)).toBe(`${mediaKey(place)}|ov`);
  });
});
