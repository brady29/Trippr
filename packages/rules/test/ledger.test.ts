import { describe, expect, it } from "vitest";
import {
  balances,
  convertMinor,
  defaultRate,
  formatMoney,
  parseMoney,
  settleUp,
  splitByWeights,
  splitEqual,
  splitExact,
  type LedgerEntry,
} from "../src/ledger";

const sum = (shares: { cents: number }[]) => shares.reduce((s, x) => s + x.cents, 0);

describe("splitting", () => {
  it("splits equally and hands out leftover cents to the first people", () => {
    const shares = splitEqual(1000, ["a", "b", "c"]);
    expect(shares).toEqual([
      { personId: "a", cents: 334 },
      { personId: "b", cents: 333 },
      { personId: "c", cents: 333 },
    ]);
    expect(sum(shares)).toBe(1000);
  });

  it("splits by weights (two shares for a couple) and always adds up", () => {
    const shares = splitByWeights(10001, [
      { personId: "couple", weight: 2 },
      { personId: "solo", weight: 1 },
      { personId: "nobody", weight: 0 },
    ]);
    expect(shares.map((s) => s.personId)).toEqual(["couple", "solo"]);
    expect(sum(shares)).toBe(10001);
    expect(shares[0]!.cents).toBe(6667);
  });

  it("accepts exact amounts within a cent per person and refuses ones that don't add up", () => {
    expect(splitExact(1000, [
      { personId: "a", cents: 333 },
      { personId: "b", cents: 333 },
      { personId: "c", cents: 333 },
    ])).toEqual([
      { personId: "a", cents: 334 },
      { personId: "b", cents: 333 },
      { personId: "c", cents: 333 },
    ]);
    expect(() => splitExact(1000, [{ personId: "a", cents: 500 }])).toThrow(/add up/);
    // The rounding gap goes on the largest share, never pushing a small one below zero.
    expect(splitExact(100, [{ personId: "tiny", cents: 1 }, { personId: "big", cents: 100 }, { personId: "mid", cents: 1 }])).toEqual([
      { personId: "tiny", cents: 1 },
      { personId: "big", cents: 98 },
      { personId: "mid", cents: 1 },
    ]);
    expect(() => splitEqual(100, [])).toThrow();
  });
});

describe("balances and settling up", () => {
  const entries: LedgerEntry[] = [
    // Ana paid the hotel for everyone.
    { paidBy: "ana", amount: 30000, shares: splitEqual(30000, ["ana", "ben", "cy"]) },
    // Ben paid dinner for himself and Cy.
    { paidBy: "ben", amount: 6000, shares: splitEqual(6000, ["ben", "cy"]) },
  ];

  it("works out what each person paid, owes and is owed", () => {
    const list = balances(entries, ["dee"]);
    const by = Object.fromEntries(list.map((b) => [b.personId, b]));
    expect(by.ana).toEqual({ personId: "ana", paid: 30000, owed: 10000, net: 20000 });
    expect(by.ben!.net).toBe(6000 - 13000);
    expect(by.cy!.net).toBe(-13000);
    expect(by.dee).toEqual({ personId: "dee", paid: 0, owed: 0, net: 0 });
    expect(list.reduce((s, b) => s + b.net, 0)).toBe(0);
  });

  it("settles everyone with the fewest obvious payments", () => {
    const transfers = settleUp(balances(entries));
    expect(transfers).toEqual([
      { from: "cy", to: "ana", cents: 13000 },
      { from: "ben", to: "ana", cents: 7000 },
    ]);
    // Recording those payments as entries brings everyone to zero.
    const after = balances([...entries, ...transfers.map((t) => ({ paidBy: t.from, amount: t.cents, shares: [{ personId: t.to, cents: t.cents }] }))]);
    expect(after.every((b) => b.net === 0)).toBe(true);
    expect(settleUp(after)).toEqual([]);
  });
});

describe("currencies", () => {
  it("converts minor units between currencies with different decimals", () => {
    // 10,000 yen at 0.0092 CAD per yen is 92.00 CAD.
    expect(convertMinor(10000, "JPY", "CAD", 0.0092)).toBe(9200);
    expect(convertMinor(9200, "CAD", "CAD", 1)).toBe(9200);
    expect(defaultRate("JPY", "CAD")).toBeCloseTo(0.0092);
    expect(defaultRate("CAD", "CAD")).toBe(1);
    expect(defaultRate("XYZ", "CAD")).toBeNull();
  });

  it("formats and parses amounts", () => {
    expect(formatMoney(123450, "CAD")).toBe("1,234.50 CAD");
    expect(formatMoney(3500, "JPY", { code: false })).toBe("3,500");
    expect(parseMoney("1,234.5", "CAD")).toBe(123450);
    expect(parseMoney("3500", "JPY")).toBe(3500);
    expect(parseMoney("0", "CAD")).toBeNull();
    expect(parseMoney("abc", "CAD")).toBeNull();
  });
});
