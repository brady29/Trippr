import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { guideMentions } from "@gadaboo/rules";
import { describe, expect, it } from "vitest";
import type { GuideRow } from "../src/repositories/guides";
import { canDelete, canEdit, canSee, toSummary, type GuideViewer } from "../src/services/guides/service";
import { loadWikivoyageSections } from "../src/services/guides/wikivoyage";
import { applyOrder, plannedOrder, writeUpMarkdown, type WriteUpItem } from "../src/services/guides/write-up";

const item = (over: Partial<WriteUpItem> & { activityId: string }): WriteUpItem => ({ title: over.activityId, planned: false, day: null, ups: 0, notes: [], ...over });

describe("write it up", () => {
  const items = [
    item({ activityId: "liked", ups: 3 }),
    item({ activityId: "day5", planned: true, day: 5 }),
    item({ activityId: "day2", planned: true, day: 2 }),
    item({ activityId: "plannedNoDay", planned: true }),
  ];

  it("lists planned places by day, then the most liked", () => {
    expect(plannedOrder(items).map((i) => i.activityId)).toEqual(["day2", "day5", "plannedNoDay", "liked"]);
  });

  it("takes a model's order but never loses or invents a place", () => {
    // Refs are 1-based positions in the list the model was given.
    expect(applyOrder(items, ["4", "1", "1", "99", "x"]).map((i) => i.activityId)).toEqual(["plannedNoDay", "liked", "day2", "day5"]);
    expect(applyOrder(items, undefined).map((i) => i.activityId)).toEqual(["day2", "day5", "plannedNoDay", "liked"]);
    expect(applyOrder(items, []).length).toBe(4);
  });

  it("writes a bullet per place in the member's own words, on one line each", () => {
    const md = writeUpMarkdown([
      item({ activityId: "a1", title: "Hotpot [the good one]", notes: ["Ask for half spicy.", "  Book ahead\n\n## not a heading "] }),
      item({ activityId: "a2", title: "Jinli" }),
    ]);
    expect(md).toBe("- [@Hotpot the good one](idea:a1): Ask for half spicy. Book ahead ## not a heading\n- [@Jinli](idea:a2)");
    expect(guideMentions(md)).toEqual(["a1", "a2"]);
  });
});

describe("who sees a guide", () => {
  const row = (over: Partial<GuideRow["guide"]> = {}, rest: Partial<GuideRow> = {}): GuideRow => ({
    guide: {
      id: "g1",
      title: "Chengdu",
      bodyMd: "Hi [@Pandas](idea:p1) and [@Gone](idea:p2)",
      cityCode: "CTU",
      status: "published",
      visibility: "trip",
      review: null,
      reviewNote: "Needs photos",
      reviewedAt: null,
      reviewedBy: null,
      tripStart: "2027-05-01",
      tripEnd: "2027-05-20",
      createdAt: "t",
      updatedAt: "t",
      publishedAt: "t",
      ...over,
    },
    authorId: "author",
    authorName: "Sam Lee",
    tripId: "trip",
    tripName: "Trip",
    cityName: "Chengdu",
    mentions: ["p1"],
    role: null,
    ...rest,
  });
  const person = (id: string, more: Partial<GuideViewer> = {}): GuideViewer => ({ id, isDemo: false, isAdmin: false, ...more });
  const author = person("author");
  const member = person("member");
  const stranger = person("stranger");
  const admin = person("admin", { isAdmin: true });

  it("keeps drafts to the author", () => {
    const draft = row({ status: "draft" }, { role: "viewer" });
    expect(canSee(draft, author)).toBe(true);
    expect(canSee(draft, member)).toBe(false);
    expect(canSee(draft, admin)).toBe(false);
  });

  it("shows trip guides to members, and public ones to everyone once approved", () => {
    expect(canSee(row({}, { role: "viewer" }), member)).toBe(true);
    expect(canSee(row(), stranger)).toBe(false);
    const pending = row({ visibility: "public", review: "pending" });
    expect(canSee(pending, stranger)).toBe(false);
    expect(canSee(pending, null)).toBe(false);
    expect(canSee(pending, admin)).toBe(true);
    const approved = row({ visibility: "public", review: "approved" });
    expect(canSee(approved, stranger)).toBe(true);
    expect(canSee(approved, null)).toBe(true);
  });

  it("lets the author edit, and the author, trip owner or an admin delete", () => {
    expect(canEdit(row(), author)).toBe(true);
    expect(canEdit(row({}, { role: "owner" }), member)).toBe(false);
    expect(canEdit(row(), { ...author, isDemo: true })).toBe(false);
    expect(canDelete(row({}, { role: "owner" }), member)).toBe(true);
    expect(canDelete(row({}, { role: "editor" }), member)).toBe(false);
    expect(canDelete(row(), admin)).toBe(true);
  });

  it("shows outsiders the author's first name and initial, and nothing private", () => {
    const outside = toSummary(row({ visibility: "public", review: "approved" }), stranger);
    expect(outside).toMatchObject({ author: { name: "Sam L.", me: false }, tripId: null, reviewNote: null, canEdit: false });
    // Mentions follow the text's order, and only ideas still in the trip count.
    expect(outside.mentions).toEqual(["p1"]);
    expect(toSummary(row({}, { role: "viewer" }), member)).toMatchObject({ author: { name: "Sam Lee" }, tripId: "trip" });
    expect(toSummary(row(), author)).toMatchObject({ author: { name: "Sam Lee", me: true }, reviewNote: "Needs photos" });
    expect(toSummary(row({}, { role: "viewer" }), { ...member, isDemo: true }).author.name).toBe("Sam L.");
  });
});

describe("Wikivoyage sections file", () => {
  const log = { warnings: [] as string[], warn(_obj: unknown, msg?: string) { this.warnings.push(msg ?? ""); } };

  it("reads the pipeline's file and leaves out empty sections and cities", () => {
    const sections = loadWikivoyageSections(resolve(import.meta.dirname, "fixtures/wikivoyage/sections.json"), log);
    expect(sections.cities).toBe(1);
    expect(sections.forCity("tyo")?.sections.map((s) => s.key)).toEqual(["see", "eat"]);
    expect(sections.forCity("OSA")).toBeNull();
  });

  it("shows nothing when the file is missing or broken", () => {
    const dir = mkdtempSync(join(tmpdir(), "wv-"));
    expect(loadWikivoyageSections(join(dir, "none.json"), log).cities).toBe(0);
    writeFileSync(join(dir, "bad.json"), "{not json");
    expect(loadWikivoyageSections(join(dir, "bad.json"), log).cities).toBe(0);
    writeFileSync(join(dir, "wrong.json"), JSON.stringify({ source: "wikipedia", cities: {} }));
    expect(loadWikivoyageSections(join(dir, "wrong.json"), log).cities).toBe(0);
    expect(log.warnings.length).toBe(2);
  });
});
