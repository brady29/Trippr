import type { ExpenseView, LedgerPerson, LedgerView } from "@gadaboo/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { client, signIn, startHarness, type Harness } from "./harness";

const TRIP = "asia-2027";
let h: Harness;
let ana: Awaited<ReturnType<typeof signIn>>;
let ben: Awaited<ReturnType<typeof signIn>>;
let cy: Awaited<ReturnType<typeof signIn>>;
let viewer: Awaited<ReturnType<typeof signIn>>;

beforeAll(async () => {
  h = await startHarness();
  ana = await signIn(h.app, "Ana Ledger");
  ben = await signIn(h.app, "Ben Ledger");
  cy = await signIn(h.app, "Cy Ledger");
  viewer = await signIn(h.app, "Vi Ledger");
  await ana.api.post(`/invites/${h.ownerInvite}/accept`);
  for (const [who, role] of [
    [ben, "editor"],
    [cy, "editor"],
    [viewer, "viewer"],
  ] as const) {
    const invite = await ana.api.post(`/trips/${TRIP}/invites`, { role });
    await who.api.post(`/invites/${invite.body.token}/accept`);
  }
});

afterAll(async () => {
  await h?.close();
});

const ledger = async () => (await ana.api.get<LedgerView>(`/trips/${TRIP}/expenses`)).body;
const net = (view: LedgerView, id: string) => view.balances.find((b) => b.personId === id)?.net ?? 0;

describe("shared expenses", () => {
  it("starts empty, in CAD, with every member on the ledger", async () => {
    const view = await ledger();
    expect(view.currency).toBe("CAD");
    expect(view.expenses).toEqual([]);
    expect(view.people.map((p) => p.id)).toEqual(expect.arrayContaining([ana.id, ben.id, cy.id, viewer.id]));
    expect(view.canEdit).toBe(true);
    expect((await viewer.api.get<LedgerView>(`/trips/${TRIP}/expenses`)).body.canEdit).toBe(false);
  });

  it("records an expense in another currency and splits it in the ledger currency", async () => {
    // Ana pays 30,000 yen for a dinner for Ana, Ben and Cy at 0.01 CAD per yen: 300 CAD.
    const res = await ana.api.post<ExpenseView>(`/trips/${TRIP}/expenses`, {
      title: "Izakaya dinner",
      amount: 30000,
      currency: "JPY",
      rate: 0.01,
      paidBy: ana.id,
      date: "2027-05-02",
      category: "food",
      split: { mode: "equal", people: [ana.id, ben.id, cy.id] },
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ kind: "expense", ledgerAmount: 30000, currency: "JPY", rate: 0.01, splitMode: "equal" });
    expect(res.body.shares.reduce((s, x) => s + x.cents, 0)).toBe(30000);

    // Ben pays 90 CAD for a taxi for himself and Cy, weighted 2 to 1.
    const taxi = await ben.api.post<ExpenseView>(`/trips/${TRIP}/expenses`, {
      title: "Taxi",
      amount: 9000,
      currency: "CAD",
      paidBy: ben.id,
      date: "2027-05-03",
      category: "transport",
      split: { mode: "shares", weights: [{ personId: ben.id, weight: 2 }, { personId: cy.id, weight: 1 }] },
    });
    expect(taxi.status).toBe(201);
    expect(taxi.body.shares).toEqual([
      { personId: ben.id, cents: 6000 },
      { personId: cy.id, cents: 3000 },
    ]);

    const view = await ledger();
    expect(view.expenses.map((e) => e.title)).toEqual(["Taxi", "Izakaya dinner"]);
    expect(net(view, ana.id)).toBe(20000);
    expect(net(view, ben.id)).toBe(9000 - 10000 - 6000);
    expect(net(view, cy.id)).toBe(-13000);
    expect(net(view, viewer.id)).toBe(0);
    expect(view.totals.spent).toBe(39000);
    expect(view.totals.byCategory).toEqual([
      { category: "food", amount: 30000 },
      { category: "transport", amount: 9000 },
    ]);
    expect(view.settleUp).toEqual([
      { from: cy.id, to: ana.id, cents: 13000 },
      { from: ben.id, to: ana.id, cents: 7000 },
    ]);
  });

  it("settles up with payments, which are not spending", async () => {
    for (const t of (await ledger()).settleUp) {
      const res = await ana.api.post(`/trips/${TRIP}/settlements`, { from: t.from, to: t.to, amount: t.cents, date: "2027-05-10" });
      expect(res.status).toBe(201);
      expect(res.body.title).toMatch(/paid Ana Ledger back/);
    }
    const view = await ledger();
    expect(view.settleUp).toEqual([]);
    expect(view.balances.every((b) => b.net === 0)).toBe(true);
    expect(view.totals.spent).toBe(39000);
  });

  it("changes an expense with its version, re-applying the stored split, and refuses a stale one", async () => {
    const taxi = (await ledger()).expenses.find((e) => e.title === "Taxi")!;
    const res = await ben.api.patch<ExpenseView>(`/expenses/${taxi.id}`, { amount: 12000, version: taxi.version });
    expect(res.status).toBe(200);
    expect(res.body.shares).toEqual([
      { personId: ben.id, cents: 8000 },
      { personId: cy.id, cents: 4000 },
    ]);
    expect(res.body.version).toBe(taxi.version + 1);
    const stale = await ben.api.patch(`/expenses/${taxi.id}`, { title: "Old", version: taxi.version });
    expect(stale.status).toBe(409);
    // Cy now owes Ben the extra 10 CAD.
    expect(net(await ledger(), cy.id)).toBe(-1000);
  });

  it("validates splits, people and currencies", async () => {
    const base = { title: "x", amount: 1000, currency: "CAD", paidBy: ana.id, date: "2027-05-04" };
    const post = (body: object) => ana.api.post(`/trips/${TRIP}/expenses`, { ...base, ...body });
    expect((await post({ split: { mode: "equal", people: ["someone-else"] } })).status).toBe(400);
    expect((await post({ split: { mode: "exact", amounts: [{ personId: ana.id, amount: 400 }] } })).status).toBe(400);
    expect((await post({ currency: "XYZ", split: { mode: "equal", people: [ana.id] } })).status).toBe(400);
    expect((await post({ paidBy: "nobody", split: { mode: "equal", people: [ana.id] } })).status).toBe(400);
    const exact = await post({ split: { mode: "exact", amounts: [{ personId: ana.id, amount: 400 }, { personId: ben.id, amount: 600 }] } });
    expect(exact.status).toBe(201);
    expect(exact.body.shares).toEqual([
      { personId: ana.id, cents: 400 },
      { personId: ben.id, cents: 600 },
    ]);
    // A rate is filled in for listed currencies when none is given.
    const thb = await post({ currency: "THB", amount: 50000, split: { mode: "equal", people: [ana.id] } });
    expect(thb.status).toBe(201);
    expect(thb.body.rate).toBeGreaterThan(0);
  });

  it("remembers which booking an expense came from, and refuses anything else there", async () => {
    const base = { title: "Train", amount: 6600, currency: "CAD", paidBy: ana.id, date: "2027-05-14", category: "transport", split: { mode: "equal", people: [ana.id] } };
    const res = await ana.api.post<ExpenseView>(`/trips/${TRIP}/expenses`, { ...base, source: "leg:lg_123" });
    expect(res.status).toBe(201);
    expect(res.body.source).toBe("leg:lg_123");
    expect((await ana.api.post(`/trips/${TRIP}/expenses`, { ...base, source: "javascript:alert(1)" })).status).toBe(400);
    expect((await ledger()).expenses.find((e) => e.id === res.body.id)?.source).toBe("leg:lg_123");
    await ana.api.del(`/expenses/${res.body.id}`);
  });

  it("saves an expense sent twice from an offline queue only once", async () => {
    const body = { title: "Queued taxi", amount: 1500, currency: "CAD", paidBy: ana.id, date: "2027-05-12", split: { mode: "equal", people: [ana.id] }, clientRef: "obabc12345" };
    const first = await ana.api.post<ExpenseView>(`/trips/${TRIP}/expenses`, body);
    const again = await ana.api.post<ExpenseView>(`/trips/${TRIP}/expenses`, body);
    expect(first.status).toBe(201);
    expect(again.body.id).toBe(first.body.id);
    expect((await ledger()).expenses.filter((e) => e.title === "Queued taxi")).toHaveLength(1);
    await ana.api.del(`/expenses/${first.body.id}`);
  });

  it("only lets editors change the ledger, and keeps strangers out", async () => {
    const body = { title: "x", amount: 1000, currency: "CAD", paidBy: viewer.id, date: "2027-05-04", split: { mode: "equal", people: [viewer.id] } };
    expect((await viewer.api.post(`/trips/${TRIP}/expenses`, body)).status).toBe(403);
    const someone = (await ledger()).expenses[0]!;
    expect((await viewer.api.del(`/expenses/${someone.id}`)).status).toBe(403);
    const stranger = await signIn(h.app, "Stranger");
    expect((await stranger.api.get(`/trips/${TRIP}/expenses`)).status).toBe(404);
    expect((await stranger.api.patch(`/expenses/${someone.id}`, { title: "x", version: 0 })).status).toBe(404);
    expect((await client(h.app).get(`/trips/${TRIP}/expenses`)).status).toBe(401);
  });

  it("adds a guest, splits with them, and merges them into their account when they join", async () => {
    const guest = (await ana.api.post<LedgerPerson>(`/trips/${TRIP}/ledger/guests`, { name: "Dee (joining later)" })).body;
    expect(guest.kind).toBe("guest");
    const res = await ana.api.post<ExpenseView>(`/trips/${TRIP}/expenses`, {
      title: "Museum",
      amount: 4000,
      currency: "CAD",
      paidBy: guest.id,
      date: "2027-05-05",
      category: "activities",
      split: { mode: "equal", people: [ana.id, guest.id] },
    });
    expect(res.status).toBe(201);
    expect(net(await ledger(), guest.id)).toBe(2000);
    // A guest in an expense can't simply be removed.
    expect((await ana.api.del(`/trips/${TRIP}/ledger/guests/${guest.id}`)).status).toBe(400);

    const dee = await signIn(h.app, "Dee Ledger");
    const invite = await ana.api.post(`/trips/${TRIP}/invites`, { role: "editor" });
    await dee.api.post(`/invites/${invite.body.token}/accept`);
    const merged = await ana.api.post<LedgerView>(`/trips/${TRIP}/ledger/merge`, { guestId: guest.id, userId: dee.id });
    expect(merged.status).toBe(200);
    expect(merged.body.people.some((p) => p.id === guest.id)).toBe(false);
    expect(net(merged.body, dee.id)).toBe(2000);
    const museum = merged.body.expenses.find((e) => e.title === "Museum")!;
    expect(museum.paidBy).toBe(dee.id);
    expect(museum.split).toEqual({ mode: "equal", people: [ana.id, dee.id] });
  });

  it("exports a spreadsheet and only changes currency before anything is recorded", async () => {
    const csv = await ana.api.get(`/trips/${TRIP}/expenses.csv`);
    expect(csv.status).toBe(200);
    expect(csv.headers["content-type"]).toMatch(/text\/csv/);
    expect(csv.text.split("\n")[0]).toMatch(/^Date,Type,Title,Category,Amount,Currency,Rate,Amount \(CAD\),Paid by/);
    expect(csv.text).toContain("Izakaya dinner");
    // A title a spreadsheet would run as a formula is written as text.
    const evil = await ana.api.post<ExpenseView>(`/trips/${TRIP}/expenses`, { title: "=HYPERLINK(1)", amount: 100, currency: "CAD", paidBy: ana.id, date: "2027-05-12", split: { mode: "equal", people: [ana.id] } });
    const csv2 = await ana.api.get(`/trips/${TRIP}/expenses.csv`);
    expect(csv2.text).toContain("'=HYPERLINK(1)");
    await ana.api.del(`/expenses/${evil.body.id}`);
    expect((await ana.api.put(`/trips/${TRIP}/ledger`, { currency: "USD" })).status).toBe(400);
    expect((await ana.api.put(`/trips/${TRIP}/ledger`, { currency: "CAD" })).status).toBe(200);
  });

  it("deletes an expense", async () => {
    const museum = (await ledger()).expenses.find((e) => e.title === "Museum")!;
    expect((await ana.api.del(`/expenses/${museum.id}`)).status).toBe(204);
    expect((await ledger()).expenses.some((e) => e.id === museum.id)).toBe(false);
  });
});
