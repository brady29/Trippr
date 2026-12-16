import {
  guideBody,
  guidePatchBody,
  guideReportBody,
  guideReviewBody,
  tripGuidesQuery,
  type AdminGuideItem,
  type AdminGuidesView,
  type GuideView,
  type TripGuidesView,
  type WikivoyageCity,
  type WriteUpResult,
} from "@gadaboo/contracts";
import { cleanGuideMarkdown, guideMentions } from "@gadaboo/rules";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app";
import type { AuthUser } from "../auth";
import { badRequest, forbidden, notFound } from "../errors";
import { newId, nowIso } from "../ids";
import type { GuideProps, GuideRow } from "../repositories/guides";
import { AiLimitError } from "../services/ai-budget";
import { canDelete, canEdit, canSee, isOutInPublic, toSummary, toView, type GuideViewer } from "../services/guides/service";
import { loadWikivoyageSections } from "../services/guides/wikivoyage";
import { applyOrder, writeUpMarkdown, writeUpTitle, type GuideOrderer, type WriteUpCity, type WriteUpItem } from "../services/guides/write-up";
import { buildRouteView } from "../services/route-view";

const idParams = z.object({ id: z.string().min(1).max(64) });
const codeParams = z.object({ code: z.string().min(2).max(12) });

const today = () => new Date().toISOString().slice(0, 10);

export interface GuideRouteOptions {
  /** Orders "Write it up" drafts; null lists them as planned. */
  orderer: GuideOrderer | null;
  /** The pipeline's Wikivoyage sections file. */
  sectionsFile: string;
}

/**
 * Guides written by people (spec feature 10).
 *
 * - Member guides: any member writes guides about the trip's cities. Drafts are the author's; published guides are
 *   for the trip's members, or for anyone once Gadaboo's admins (ADMIN_USER_IDS) have reviewed them. Only the author
 *   edits; the author, the trip's owner or an admin deletes. Public guides can be reported, which tells the admins.
 * - Wikivoyage in its own words: a city's See, Eat and Get around sections, as written, with link and licence.
 * - Write it up: after the trip's last day, a draft guide per city from what was planned, liked and commented on.
 */
export function guideRoutes(app: FastifyInstance, ctx: AppContext, options: GuideRouteOptions) {
  const { repos, guards } = ctx;
  const wikivoyage = loadWikivoyageSections(options.sectionsFile, ctx.log);
  const admins = new Set(ctx.config.ADMIN_USER_IDS);
  const isAdmin = (user: AuthUser | undefined) => Boolean(user && !user.isDemo && admins.has(user.id));
  const viewerOf = (user: AuthUser | undefined): GuideViewer | null => (user ? { id: user.id, isDemo: user.isDemo, isAdmin: isAdmin(user) } : null);
  const deps = { repos, media: ctx.media };

  /** The current route's dates, cities in order and the trip day each planned idea is on. */
  async function tripFacts(tripId: string) {
    const routeId = await repos.calendar.currentRouteId(tripId);
    const stored = routeId ? await repos.routes.load(routeId) : null;
    if (!routeId || !stored || !stored.stops.length) return null;
    const view = buildRouteView(stored, "owner");
    const cities = new Map<string, string>();
    for (const s of view.stops) if (!cities.has(s.city.code)) cities.set(s.city.code, s.city.name);
    const plannedDays = new Map<string, number | null>();
    for (const s of view.stops) for (const p of s.planned) if (p.id && !plannedDays.has(p.id)) plannedDays.set(p.id, p.day ?? null);
    return { routeId, start: view.trip.startDate, end: view.checks.returnDate, cities, plannedDays };
  }

  async function findVisible(id: string, viewer: GuideViewer | null): Promise<GuideRow> {
    const row = await repos.guides.get(id, viewer?.id ?? null);
    // Guides someone can't see answer as missing, so ids can't be probed.
    if (!row || !canSee(row, viewer)) throw notFound("Guide");
    return row;
  }

  async function reload(id: string, viewer: GuideViewer): Promise<GuideView> {
    const row = await repos.guides.get(id, viewer.id);
    if (!row) throw notFound("Guide");
    return toView(deps, row, viewer);
  }

  async function checkCity(code: string) {
    const city = await repos.cities.get(code.toUpperCase());
    if (!city) throw badRequest(`Gadaboo doesn't know the city ${code}`);
    return city.code;
  }

  /** The review a guide needs after this change: none for trip guides, and a fresh one for public text that changed. */
  function nextReview(before: GuideProps | null, after: Pick<GuideProps, "status" | "visibility" | "title" | "bodyMd">): Pick<GuideProps, "review" | "reviewNote"> {
    if (after.visibility !== "public") return { review: null, reviewNote: null };
    const unchanged = before && before.visibility === "public" && before.title === after.title && before.bodyMd === after.bodyMd;
    if (unchanged && before.review) return { review: before.review, reviewNote: before.reviewNote };
    return { review: after.status === "published" ? "pending" : null, reviewNote: null };
  }

  function tellAdmins(row: GuideRow, reason: string) {
    for (const adminId of admins) {
      void ctx.notices
        .send(adminId, {
          kind: "guide_report",
          tripId: null,
          title: "A guide was reported",
          body: `"${row.guide.title}": ${reason.slice(0, 200)}`,
          url: "/admin/guides",
          dedupeKey: `guide-report:${row.guide.id}`,
        })
        .catch((err) => ctx.log.warn({ err }, "guides: couldn't tell an admin about a report"));
    }
  }

  // --- member guides ------------------------------------------------------------------------------------------

  app.get("/trips/:id/guides", async (req): Promise<TripGuidesView> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await guards.trip(user, id, "viewer");
    const { city } = ctx.parse(tripGuidesQuery, req.query);
    const viewer = viewerOf(user);
    const facts = await tripFacts(id);
    const own = (await repos.guides.byTrip(id, user.id, city?.toUpperCase() ?? null)).filter((r) => canSee(r, viewer));
    const codes = city ? [city.toUpperCase()] : [...(facts?.cities.keys() ?? [])];
    const others = (await repos.guides.publicForCities(codes, id, user.id)).filter((r) => canSee(r, viewer));
    return {
      guides: [...own, ...others].map((r) => toSummary(r, viewer)),
      canWrite: !user.isDemo,
      writeUp: { available: Boolean(facts && !user.isDemo && today() >= facts.end), returnDate: facts?.end ?? null },
    };
  });

  app.post("/trips/:id/guides", async (req, reply): Promise<GuideView> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await guards.trip(user, id, "viewer");
    const body = ctx.parse(guideBody, req.body);
    const cityCode = await checkCity(body.cityCode);
    const bodyMd = cleanGuideMarkdown(body.bodyMd);
    const facts = await tripFacts(id);
    const now = nowIso();
    const props: GuideProps = {
      id: newId("gd"),
      title: body.title,
      bodyMd,
      cityCode,
      status: body.status,
      visibility: body.visibility,
      ...nextReview(null, { status: body.status, visibility: body.visibility, title: body.title, bodyMd }),
      reviewedAt: null,
      reviewedBy: null,
      tripStart: facts?.start ?? null,
      tripEnd: facts?.end ?? null,
      createdAt: now,
      updatedAt: now,
      publishedAt: body.status === "published" ? now : null,
    };
    await repos.guides.create(id, user.id, props, guideMentions(bodyMd));
    reply.status(201);
    return reload(props.id, viewerOf(user)!);
  });

  /** One guide. Public, reviewed guides can be read without signing in (the share page shows them). */
  app.get("/guides/:id", async (req): Promise<GuideView> => {
    const { id } = ctx.parse(idParams, req.params);
    const viewer = viewerOf(req.authUser);
    return toView(deps, await findVisible(id, viewer), viewer);
  });

  app.patch("/guides/:id", async (req): Promise<GuideView> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const viewer = viewerOf(user)!;
    const row = await findVisible(id, viewer);
    if (!canEdit(row, viewer)) throw forbidden("Only the person who wrote this guide can change it");
    // A guide outlives its writer's place on the trip, but only members write about a trip.
    if (!row.role) throw forbidden("You're no longer on this trip");
    const body = ctx.parse(guidePatchBody, req.body);
    const before = row.guide;
    const bodyMd = body.bodyMd !== undefined ? cleanGuideMarkdown(body.bodyMd) : before.bodyMd;
    const next = {
      title: body.title ?? before.title,
      bodyMd,
      status: body.status ?? before.status,
      visibility: body.visibility ?? before.visibility,
    };
    const facts = await tripFacts(row.tripId);
    const now = nowIso();
    await repos.guides.update(
      id,
      {
        ...next,
        ...(body.cityCode !== undefined ? { cityCode: await checkCity(body.cityCode) } : {}),
        ...nextReview(before, next),
        tripStart: facts?.start ?? before.tripStart,
        tripEnd: facts?.end ?? before.tripEnd,
        updatedAt: now,
        publishedAt: next.status === "published" ? (before.publishedAt ?? now) : null,
      },
      body.bodyMd !== undefined ? guideMentions(bodyMd) : undefined,
    );
    return reload(id, viewer);
  });

  app.delete("/guides/:id", async (req, reply) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const viewer = viewerOf(user);
    const row = await findVisible(id, viewer);
    if (!canDelete(row, viewer)) throw forbidden("Only the person who wrote this guide, or the trip's owner, can delete it");
    await repos.guides.remove(id);
    reply.status(204);
  });

  /** Report a public guide. Each person has one open report per guide; the admins are told about each. */
  app.post("/guides/:id/report", async (req, reply) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const row = await findVisible(id, viewerOf(user));
    if (!isOutInPublic(row)) throw badRequest("Only public guides can be reported");
    const { reason } = ctx.parse(guideReportBody, req.body);
    const recorded = await repos.guides.report(id, user.id, reason);
    if (recorded) tellAdmins(row, reason);
    reply.status(recorded ? 201 : 200);
    return { reported: true };
  });

  // --- review ---------------------------------------------------------------------------------------------------

  function requireAdmin(req: FastifyRequest) {
    const user = ctx.user(req);
    if (!isAdmin(user)) throw forbidden("Only Gadaboo's admins can review guides");
    return user;
  }

  app.get("/admin/guides", async (req): Promise<AdminGuidesView> => {
    const user = requireAdmin(req);
    const viewer = viewerOf(user)!;
    const item = async (row: GuideRow): Promise<AdminGuideItem> => ({
      ...(await toView(deps, row, viewer)),
      tripName: row.tripName,
      reports: await repos.guides.reports(row.guide.id),
    });
    const pending = await repos.guides.reviewQueue(user.id);
    const reported: GuideRow[] = [];
    for (const { id } of await repos.guides.reported()) {
      const row = await repos.guides.get(id, user.id);
      if (row) reported.push(row);
    }
    return { pending: await Promise.all(pending.map(item)), reported: await Promise.all(reported.map(item)) };
  });

  app.post("/admin/guides/:id/review", async (req): Promise<GuideView> => {
    const user = requireAdmin(req);
    const { id } = ctx.parse(idParams, req.params);
    const { decision, note } = ctx.parse(guideReviewBody, req.body);
    const row = await repos.guides.get(id, user.id);
    if (!row) throw notFound("Guide");
    if (row.guide.visibility !== "public" || row.guide.status !== "published") throw badRequest("Only published public guides are reviewed");
    const now = nowIso();
    await repos.guides.update(id, {
      review: decision === "approve" ? "approved" : "rejected",
      reviewNote: decision === "reject" ? (note ?? null) : null,
      reviewedAt: now,
      reviewedBy: user.id,
    });
    await repos.guides.clearReports(id);
    return reload(id, viewerOf(user)!);
  });

  // --- write it up -----------------------------------------------------------------------------------------------

  app.post("/trips/:id/guides/write-up", async (req, reply): Promise<WriteUpResult> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await guards.trip(user, id, "viewer");
    const facts = await tripFacts(id);
    if (!facts) throw badRequest("This trip has no stops to write about yet");
    if (today() < facts.end) throw badRequest("You can write it up once the trip's last day has passed");

    const written = new Set((await repos.guides.byTrip(id, user.id)).filter((r) => r.authorId === user.id).map((r) => r.guide.cityCode));
    const library = await repos.activities.list(id, user.id);
    const skipped: WriteUpResult["skipped"] = [];
    const cities: WriteUpCity[] = [];
    for (const [cityCode, cityName] of facts.cities) {
      if (written.has(cityCode)) {
        skipped.push({ cityCode, cityName, reason: "written" });
        continue;
      }
      const items: WriteUpItem[] = [];
      for (const a of library.filter((x) => x.cityCode === cityCode)) {
        const planned = facts.plannedDays.has(a.id);
        if (!planned && !(a.ups ?? 0) && !a.commentCount) continue;
        const notes = a.commentCount ? (await repos.activities.comments(a.id)).filter((c) => c.author.id === user.id).map((c) => c.text) : [];
        items.push({ activityId: a.id, title: a.title, planned, day: facts.plannedDays.get(a.id) ?? null, ups: a.ups ?? 0, notes });
      }
      if (items.length) cities.push({ cityCode, cityName, items });
      else skipped.push({ cityCode, cityName, reason: "empty" });
    }

    // The model only puts places in order; past the AI budget, or if it fails, they're listed as planned.
    let order: Record<string, string[]> | null = null;
    if (options.orderer && cities.length) {
      const orderer = options.orderer;
      try {
        order = await ctx.ai.guard(user, "agent", () =>
          orderer.order(cities.map((c) => ({ ...c, items: c.items.map((item, i) => ({ ref: String(i + 1), title: item.title, planned: item.planned, day: item.day, notes: item.notes })) }))),
        );
      } catch (err) {
        if (!(err instanceof AiLimitError)) ctx.log.warn({ err }, "guides: couldn't order the write-up; listing as planned");
        order = null;
      }
    }

    const viewer = viewerOf(user)!;
    const guides: GuideView[] = [];
    for (const c of cities) {
      const bodyMd = cleanGuideMarkdown(writeUpMarkdown(applyOrder(c.items, order?.[c.cityCode])));
      const now = nowIso();
      const props: GuideProps = {
        id: newId("gd"),
        title: writeUpTitle(c.cityName),
        bodyMd,
        cityCode: c.cityCode,
        status: "draft",
        visibility: "trip",
        review: null,
        reviewNote: null,
        reviewedAt: null,
        reviewedBy: null,
        tripStart: facts.start,
        tripEnd: facts.end,
        createdAt: now,
        updatedAt: now,
        publishedAt: null,
      };
      await repos.guides.create(id, user.id, props, guideMentions(bodyMd));
      guides.push(await reload(props.id, viewer));
    }
    reply.status(201);
    return { guides, ordered: order !== null, skipped };
  });

  // --- Wikivoyage ------------------------------------------------------------------------------------------------

  app.get("/cities/:code/wikivoyage", async (req, reply): Promise<WikivoyageCity> => {
    ctx.user(req);
    const { code } = ctx.parse(codeParams, req.params);
    const city = wikivoyage.forCity(code);
    if (!city) throw notFound("Wikivoyage text for this city");
    reply.header("cache-control", "private, max-age=86400");
    return city;
  });
}
