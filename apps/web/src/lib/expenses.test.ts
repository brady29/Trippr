import type { ExpenseView } from "@gadaboo/contracts";
import { describe, expect, it } from "vitest";
import { bookingExpenseHref, bookingSource, checkDraft, draftFrom, initialFromParams, newDraft } from "./expenses";

const view = {
  currency: "CAD",
  people: [
    { id: "ana", name: "Ana", kind: "member" as const },
    { id: "ben", name: "Ben", kind: "member" as const },
    { id: "g1", name: "Cy", kind: "guest" as const },
  ],
};

describe("expense drafts", () => {
  it("starts with me paying, split equally between everyone, today", () => {
    const d = newDraft(view, "ben", "2027-05-01");
    expect(d).toMatchObject({ paidBy: "ben", currency: "CAD", date: "2027-05-01", mode: "equal", people: ["ana", "ben", "g1"] });
    expect(newDraft(view, "stranger", "2027-05-01").paidBy).toBe("ana");
  });

  it("explains what is missing, one thing at a time", () => {
    const d = newDraft(view, "ana", "2027-05-01");
    expect(checkDraft(d, "CAD").problem).toMatch(/title/);
    expect(checkDraft({ ...d, title: "Lunch" }, "CAD").problem).toMatch(/amount/);
    expect(checkDraft({ ...d, title: "Lunch", amount: "30", people: [] }, "CAD").problem).toMatch(/who it was for/);
  });

  it("builds an equal split with a preview in the ledger currency", () => {
    const d = { ...newDraft(view, "ana", "2027-05-01"), title: "Lunch", amount: "3,000", currency: "JPY", rate: "0.01" };
    const r = checkDraft(d, "CAD");
    expect(r.problem).toBeNull();
    expect(r.body).toMatchObject({ amount: 3000, currency: "JPY", rate: 0.01, split: { mode: "equal", people: ["ana", "ben", "g1"] } });
    expect(r.ledgerAmount).toBe(3000);
    expect(r.preview.map((s) => s.cents)).toEqual([1000, 1000, 1000]);
  });

  it("fills in a default rate, and leaves it out for the ledger currency", () => {
    const d = { ...newDraft(view, "ana", "2027-05-01"), title: "Lunch", amount: "100", currency: "THB" };
    expect(checkDraft(d, "CAD").rate).toBeGreaterThan(0);
    const cad = checkDraft({ ...d, currency: "CAD" }, "CAD");
    expect(cad.body).not.toHaveProperty("rate");
  });

  it("checks that exact amounts add up and says by how much they don't", () => {
    const d = { ...newDraft(view, "ana", "2027-05-01"), title: "Hotel", amount: "100", mode: "exact" as const, exact: { ana: "60", ben: "30" } };
    expect(checkDraft(d, "CAD").problem).toBe("The amounts add up to 90.00; 10.00 left to assign");
    const ok = checkDraft({ ...d, exact: { ana: "60", ben: "40" } }, "CAD");
    expect(ok.body?.split).toEqual({ mode: "exact", amounts: [{ personId: "ana", amount: 6000 }, { personId: "ben", amount: 4000 }] });
  });

  it("weights shares and skips people with none", () => {
    const d = { ...newDraft(view, "ana", "2027-05-01"), title: "Taxi", amount: "90", mode: "shares" as const, weights: { ana: "2", ben: "1", g1: "0" } };
    const r = checkDraft(d, "CAD");
    expect(r.body?.split).toEqual({ mode: "shares", weights: [{ personId: "ana", weight: 2 }, { personId: "ben", weight: 1 }] });
    expect(r.preview).toEqual([
      { personId: "ana", cents: 6000 },
      { personId: "ben", cents: 3000 },
    ]);
  });

  it("round-trips a stored expense into a draft for editing", () => {
    const stored: ExpenseView = {
      id: "ex1",
      kind: "expense",
      title: "Hotel",
      amount: 500000,
      currency: "JPY",
      rate: 0.0092,
      ledgerAmount: 4600,
      paidBy: "ben",
      date: "2027-05-02",
      category: "stay",
      splitMode: "shares",
      split: { mode: "shares", weights: [{ personId: "ana", weight: 1 }, { personId: "ben", weight: 2 }] },
      shares: [],
      notes: null,
      source: null,
      createdBy: "ben",
      createdAt: "",
      updatedAt: "",
      version: 3,
    };
    const d = draftFrom(stored, view);
    expect(d).toMatchObject({ amount: "500000", currency: "JPY", rate: "0.0092", mode: "shares", weights: { ana: "1", ben: "2", g1: "0" } });
    expect(checkDraft(d, "CAD").body).toMatchObject({ amount: 500000, rate: 0.0092 });
  });
});

describe("drafts from a booking", () => {
  it("starts from what the booking says and keeps where it came from", () => {
    const d = { ...newDraft(view, "ana", "2027-05-01", { title: "Train to Xi'an", amount: "660", category: "transport", date: "2027-05-14", source: "leg:lg_1" }) };
    expect(d).toMatchObject({ title: "Train to Xi'an", amount: "660", category: "transport", date: "2027-05-14", paidBy: "ana", people: ["ana", "ben", "g1"] });
    expect(checkDraft(d, "CAD").body).toMatchObject({ amount: 66000, source: "leg:lg_1" });
  });
});

describe("from the Bookings page", () => {
  const leg = { kind: "leg", id: "lg_1", stopId: "s1", mode: "hsr", from: { name: "Beijing West" }, to: { name: "Xi'an North" }, number: "G87", date: "2027-05-14", groupCad: 660, pricePerPersonCad: 110 } as never;
  const stay = { kind: "stay", id: "x", stopId: "s2", hotelId: "ht_1", hotelName: "Bell Tower Inn", nights: 3, date: "2027-05-14", groupCad: null } as never;

  it("links to the Expenses page with the form filled in, and reads it back", () => {
    const href = bookingExpenseHref("t1", leg);
    expect(href.startsWith("/trips/t1/expenses?")).toBe(true);
    const initial = initialFromParams(new URL(href, "https://x.test").searchParams)!;
    expect(initial).toEqual({ title: "Train Beijing West to Xi'an North (G87)", amount: "660.00", currency: "CAD", category: "transport", date: "2027-05-14", source: "leg:lg_1" });
    expect(bookingSource(stay)).toBe("stay:s2:ht_1");
    expect(new URL(bookingExpenseHref("t1", stay), "https://x.test").searchParams.has("amount")).toBe(false);
    expect(initialFromParams(new URLSearchParams("title=x"))).toBeNull();
  });
});

describe("starting rates", () => {
  it("uses the day's rates when they cover both currencies, else the rough table", async () => {
    const { startingRate } = await import("./expenses");
    const fx = { cadPer: { CAD: 1, JPY: 0.0095, USD: 1.4 } };
    expect(startingRate("JPY", "CAD", fx)).toBeCloseTo(0.0095);
    expect(startingRate("JPY", "USD", fx)).toBeCloseTo(0.0095 / 1.4);
    expect(startingRate("THB", "CAD", fx)).toBeCloseTo(0.039);
    expect(startingRate("CAD", "CAD", fx)).toBe(1);
    const d = { ...newDraft(view, "ana", "2027-05-01"), title: "Lunch", amount: "1000", currency: "JPY" };
    expect(checkDraft(d, "CAD", fx).rate).toBeCloseTo(0.0095);
  });
});
