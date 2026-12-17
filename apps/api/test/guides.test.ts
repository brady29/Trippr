import { resolve } from "node:path";
import type { AdminGuidesView, GuideView, TripGuidesView, WikivoyageCity, WriteUpResult } from "@gadaboo/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRepositories } from "../src/repositories";
import { publicGuidesForRoute } from "../src/services/guides/service";
import type { GuideOrderer } from "../src/services/guides/write-up";
import { createMedia } from "../src/services/media/service";
import type { Mailer } from "../src/services/reminders/mailer";
import { client, signIn, startHarness, type Harness } from "./harness";

const TRIP = "asia-2027";
const ADMIN_EMAIL = "admin@guides.test";
const ADMIN_ID = "dev_admin-guides-test";

/** Orders by reversing what it was given, and records what it saw; "fail" makes it throw. */
let ordererMode: "reverse" | "fail" = "reverse";
const orderCalls: Parameters<GuideOrderer["order"]>[0][] = [];
const orderer: GuideOrderer = {
  async order(cities) {
    orderCalls.push(cities);
    if (ordererMode === "fail") throw new Error("model down");
    return Object.fromEntries(cities.map((c) => [c.cityCode, c.items.map((i) => i.ref).reverse()]));
  },
};
const emails: { to: string; subject: string; text: string }[] = [];
const mailer: Mailer = { send: async (m) => void emails.push(m) };

type Person = Awaited<ReturnType<typeof signIn>>;
let h: Harness;
let owner: Person;
let editor: Person;
let viewer: Person;
let stranger: Person;
let admin: Person;
const anonymous = () => client(h.app);

beforeAll(async () => {
  h = await startHarness({
    env: { ADMIN_USER_IDS: ADMIN_ID, WIKIVOYAGE_SECTIONS_FILE: resolve(import.meta.dirname, "fixtures/wikivoyage/sections.json") },
    guideOrderer: orderer,
    mailer,
  });
  owner = await signIn(h.app, "Guide Owner");
  editor = await signIn(h.app, "Guide Editor");
  viewer = await signIn(h.app, "Guide Viewer");
  stranger = await signIn(h.app, "Sam Stranger");
  const res = await client(h.app).post<{ token: string; user: { id: string } }>("/auth/dev-login", { name: "Ada Admin", email: ADMIN_EMAIL });
  admin = { token: res.body.token, id: res.body.user.id, api: client(h.app, res.body.token) };
  expect(admin.id).toBe(ADMIN_ID);
  await owner.api.post(`/invites/${h.ownerInvite}/accept`);
  for (const [who, role] of [
    [editor, "editor"],
    [viewer, "viewer"],
  ] as const) {
    const invite = await owner.api.post(`/trips/${TRIP}/invites`, { role });
    await who.api.post(`/invites/${invite.body.token}/accept`);
  }
});

afterAll(async () => {
  await h?.close();
});

describe("member guides", () => {
  let guide: GuideView;

  it("lets a member write a draft that only they can see, with HTML stripped and mentions linked", async () => {
    const res = await owner.api.post<GuideView>(`/trips/${TRIP}/guides`, {
      title: "Guangzhou in four days",
      cityCode: "CAN",
      bodyMd: "## Go early\n\nRide up [@Canton Tower](idea:act-canton-tower) <script>alert(1)</script>and skip [@Nowhere](idea:act-not-here).",
    });
    expect(res.status).toBe(201);
    guide = res.body;
    expect(guide).toMatchObject({ status: "draft", visibility: "trip", review: null, cityName: "Guangzhou", canEdit: true, canDelete: true });
    expect(guide.author).toEqual({ name: "Guide Owner", me: true });
    expect(guide.bodyMd).not.toContain("<script>");
    expect(guide.bodyMd).toContain("alert(1)");
    // Only ideas in this trip count as mentions.
    expect(guide.mentions).toEqual(["act-canton-tower"]);
    expect(guide.places.map((p) => p.id)).toEqual(["act-canton-tower"]);
    expect(guide.tripDates?.start).toBe("2027-09-13");

    expect((await viewer.api.get(`/guides/${guide.id}`)).status).toBe(404);
    expect((await viewer.api.get<TripGuidesView>(`/trips/${TRIP}/guides`)).body.guides).toEqual([]);
    expect((await owner.api.get<TripGuidesView>(`/trips/${TRIP}/guides`)).body.guides.map((g) => g.id)).toEqual([guide.id]);
  });

  it("refuses bad input and cities Gadaboo doesn't know", async () => {
    expect((await owner.api.post(`/trips/${TRIP}/guides`, { title: "", cityCode: "CAN" })).status).toBe(400);
    expect((await owner.api.post(`/trips/${TRIP}/guides`, { title: "x", cityCode: "ZZZ" })).status).toBe(400);
    expect((await stranger.api.post(`/trips/${TRIP}/guides`, { title: "x", cityCode: "CAN" })).status).toBe(404);
  });

  it("shows a published trip guide to the trip's members only", async () => {
    const res = await owner.api.patch<GuideView>(`/guides/${guide.id}`, { status: "published" });
    expect(res.body).toMatchObject({ status: "published", review: null });
    expect(res.body.publishedAt).toBeTruthy();
    const seen = await viewer.api.get<GuideView>(`/guides/${guide.id}`);
    expect(seen.status).toBe(200);
    expect(seen.body).toMatchObject({ author: { name: "Guide Owner", me: false }, tripId: TRIP, canEdit: false, canDelete: false });
    const list = (await viewer.api.get<TripGuidesView>(`/trips/${TRIP}/guides?city=CAN`)).body;
    expect(list.guides.map((g) => g.id)).toEqual([guide.id]);
    expect((await viewer.api.get<TripGuidesView>(`/trips/${TRIP}/guides?city=TYO`)).body.guides).toEqual([]);
    expect((await stranger.api.get(`/guides/${guide.id}`)).status).toBe(404);
    expect((await anonymous().get(`/guides/${guide.id}`)).status).toBe(404);
    expect((await stranger.api.get(`/trips/${TRIP}/guides`)).status).toBe(404);
  });

  it("lets only the author edit, and the author or the trip's owner delete", async () => {
    expect((await viewer.api.patch(`/guides/${guide.id}`, { title: "Mine now" })).status).toBe(403);
    expect((await editor.api.patch(`/guides/${guide.id}`, { title: "Mine now" })).status).toBe(403);
    expect((await stranger.api.patch(`/guides/${guide.id}`, { title: "Mine now" })).status).toBe(404);
    expect((await viewer.api.del(`/guides/${guide.id}`)).status).toBe(403);

    const theirs = await editor.api.post<GuideView>(`/trips/${TRIP}/guides`, { title: "Editor's Beijing", cityCode: "BJS", status: "published" });
    expect(theirs.status).toBe(201);
    expect((await viewer.api.del(`/guides/${theirs.body.id}`)).status).toBe(403);
    expect((await owner.api.del(`/guides/${theirs.body.id}`)).status).toBe(204);
    expect((await editor.api.get(`/guides/${theirs.body.id}`)).status).toBe(404);
  });

  it("keeps the demo account read-only", async () => {
    const demo = client(h.app, (await client(h.app).post<{ token: string }>("/auth/demo")).body.token);
    // The demo opens only its own trip: it reads that trip's guides and writes none.
    const list = await demo.get<TripGuidesView>(`/trips/demo-trip/guides`);
    expect(list.status).toBe(200);
    expect(list.body.canWrite).toBe(false);
    expect((await demo.post(`/trips/demo-trip/guides`, { title: "x", cityCode: "OSA" })).status).toBe(403);
    expect((await demo.get(`/trips/${TRIP}/guides`)).status).toBe(404);
  });

  describe("public guides", () => {
    it("waits for review before anyone outside the trip sees it", async () => {
      const res = await owner.api.patch<GuideView>(`/guides/${guide.id}`, { visibility: "public" });
      expect(res.body).toMatchObject({ visibility: "public", review: "pending" });
      expect((await stranger.api.get(`/guides/${guide.id}`)).status).toBe(404);
      // Reporting is for guides that are out in public.
      expect((await viewer.api.post(`/guides/${guide.id}/report`, { reason: "x" })).status).toBe(400);
      expect((await owner.api.get(`/admin/guides`)).status).toBe(403);
      const queue = await admin.api.get<AdminGuidesView>("/admin/guides");
      expect(queue.status).toBe(200);
      expect(queue.body.pending.map((g) => g.id)).toEqual([guide.id]);
      expect(queue.body.pending[0]).toMatchObject({ tripName: expect.any(String), author: { name: "Guide O." } });
      expect((await owner.api.post(`/admin/guides/${guide.id}/review`, { decision: "approve" })).status).toBe(403);
    });

    it("is out in public once approved, with the author as first name and initial", async () => {
      const ok = await admin.api.post<GuideView>(`/admin/guides/${guide.id}/review`, { decision: "approve" });
      expect(ok.body.review).toBe("approved");
      const seen = await stranger.api.get<GuideView>(`/guides/${guide.id}`);
      expect(seen.status).toBe(200);
      expect(seen.body).toMatchObject({ author: { name: "Guide O.", me: false }, tripId: null, canEdit: false, reviewNote: null });
      expect(seen.body.places[0]).toMatchObject({ id: "act-canton-tower", photo: null });
      expect((await anonymous().get(`/guides/${guide.id}`)).status).toBe(200);
    });

    it("gives the share page the route's public guides", async () => {
      const repos = createRepositories(h.db);
      const media = createMedia({ repos, fetch: null, userAgent: "test" });
      const routeId = (await owner.api.get(`/trips/${TRIP}`)).body.routes.find((r: { isCurrent: boolean }) => r.isCurrent).id as string;
      const guides = await publicGuidesForRoute({ repos, media }, routeId);
      expect(guides.map((g) => g.id)).toEqual([guide.id]);
      expect(guides[0]).toMatchObject({ author: { name: "Guide O.", me: false }, tripId: null, canEdit: false, canDelete: false });
    });

    it("records reports once per person and tells the admins", async () => {
      expect((await anonymous().post(`/guides/${guide.id}/report`, { reason: "Spam" })).status).toBe(401);
      expect((await stranger.api.post(`/guides/${guide.id}/report`, { reason: "" })).status).toBe(400);
      expect((await stranger.api.post(`/guides/${guide.id}/report`, { reason: "Copied from a blog" })).status).toBe(201);
      expect((await stranger.api.post(`/guides/${guide.id}/report`, { reason: "Again" })).status).toBe(200);
      await new Promise((r) => setTimeout(r, 50));
      expect(emails.filter((e) => e.to === ADMIN_EMAIL).map((e) => e.subject)).toEqual(["A guide was reported"]);
      const view = (await admin.api.get<AdminGuidesView>("/admin/guides")).body;
      expect(view.reported.map((g) => g.id)).toEqual([guide.id]);
      expect(view.reported[0]!.reports).toEqual([{ reason: "Copied from a blog", at: expect.any(String), by: "Sam Stranger" }]);
    });

    it("goes back to review when its text changes, and can be turned down", async () => {
      await owner.api.patch(`/guides/${guide.id}`, { bodyMd: "New words." });
      expect((await stranger.api.get(`/guides/${guide.id}`)).status).toBe(404);
      const no = await admin.api.post<GuideView>(`/admin/guides/${guide.id}/review`, { decision: "reject", note: "Please add your own photos" });
      expect(no.body.review).toBe("rejected");
      expect((await owner.api.get<GuideView>(`/guides/${guide.id}`)).body.reviewNote).toBe("Please add your own photos");
      expect((await viewer.api.get<GuideView>(`/guides/${guide.id}`)).body.reviewNote).toBeNull();
      expect((await stranger.api.get(`/guides/${guide.id}`)).status).toBe(404);
      // Reviewing deals with the reports.
      expect((await admin.api.get<AdminGuidesView>("/admin/guides")).body.reported).toEqual([]);
    });
  });
});

describe("Wikivoyage in its own words", () => {
  it("serves a city's sections as written, with the link and licence", async () => {
    const res = await viewer.api.get<WikivoyageCity>("/cities/TYO/wikivoyage");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ cityCode: "TYO", article: "Tokyo", url: "https://en.wikivoyage.org/wiki/Tokyo", licence: "CC BY-SA 4.0" });
    // Empty sections are left out.
    expect(res.body.sections.map((s) => s.key)).toEqual(["see", "eat"]);
    expect(res.body.sections[0]!.blocks[2]).toEqual({ kind: "item", name: "Senso-ji", text: "A fixture listing." });
    expect((await viewer.api.get("/cities/tyo/wikivoyage")).status).toBe(200);
    expect((await viewer.api.get("/cities/OSA/wikivoyage")).status).toBe(404);
    expect((await anonymous().get("/cities/TYO/wikivoyage")).status).toBe(401);
  });
});

describe("write it up", () => {
  it("waits until the trip's last day has passed", async () => {
    const view = (await editor.api.get<TripGuidesView>(`/trips/${TRIP}/guides`)).body;
    expect(view.writeUp.available).toBe(false);
    expect((await editor.api.post(`/trips/${TRIP}/guides/write-up`)).status).toBe(400);
  });

  it("drafts a guide per city from what was planned, liked and commented on, in the member's own words", async () => {
    expect((await owner.api.patch(`/trips/${TRIP}`, { startDate: "2020-03-01" })).status).toBe(200);
    expect((await editor.api.get<TripGuidesView>(`/trips/${TRIP}/guides`)).body.writeUp.available).toBe(true);
    await editor.api.post("/activities/act-canton-tower/comments", { text: "Go up at sunset.\n\n# Not a heading" });
    await viewer.api.post("/activities/act-canton-tower/comments", { text: "Someone else's words" });

    const res = await editor.api.post<WriteUpResult>(`/trips/${TRIP}/guides/write-up`);
    expect(res.status).toBe(201);
    expect(res.body.ordered).toBe(true);
    const can = res.body.guides.find((g) => g.cityCode === "CAN")!;
    expect(can).toMatchObject({ title: "Guangzhou guide", status: "draft", visibility: "trip", author: { me: true } });
    expect(can.bodyMd).toContain("(idea:act-canton-tower): Go up at sunset. # Not a heading");
    expect(can.bodyMd).not.toContain("Someone else's words");
    expect(can.mentions).toEqual(expect.arrayContaining(["act-canton-tower", "act-dim-sum"]));
    // The model only saw refs, titles and the editor's own notes, and its order was used.
    const call = orderCalls.at(-1)!.find((c) => c.cityCode === "CAN")!;
    expect(call.items.flatMap((i) => i.notes)).toEqual(["Go up at sunset.\n\n# Not a heading"]);
    const firstRef = call.items.at(-1)!;
    expect(can.places[0]!.title).toBe(firstRef.title);
    // Every city on the route with a plan gets a draft; none is published.
    expect(res.body.guides.length).toBeGreaterThan(3);
    expect(res.body.guides.every((g) => g.status === "draft")).toBe(true);
    expect((await viewer.api.get(`/guides/${can.id}`)).status).toBe(404);
  });

  it("skips cities already written, and lists them as planned without the model", async () => {
    const again = await editor.api.post<WriteUpResult>(`/trips/${TRIP}/guides/write-up`);
    expect(again.body.guides).toEqual([]);
    expect(again.body.skipped.filter((s) => s.reason === "written").length).toBeGreaterThan(3);

    ordererMode = "fail";
    const res = await viewer.api.post<WriteUpResult>(`/trips/${TRIP}/guides/write-up`);
    expect(res.status).toBe(201);
    expect(res.body.ordered).toBe(false);
    const can = res.body.guides.find((g) => g.cityCode === "CAN")!;
    expect(can.bodyMd).toContain("Someone else's words");
    expect(can.bodyMd.split("\n").every((line) => line.startsWith("- [@"))).toBe(true);
  });
});
