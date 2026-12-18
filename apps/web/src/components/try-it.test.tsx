import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { IDEAS, PLAN_SIZE, planChange, rankIdeas, settle, STARTING_EXPENSES, TryIt } from "./try-it";

afterEach(cleanup);

const top = (mine: Record<string, -1 | 0 | 1>) =>
  rankIdeas(IDEAS, mine)
    .slice(0, PLAN_SIZE)
    .map((i) => i.id);

describe("try it: voting", () => {
  it("starts with the group's own favourites on the plan", () => {
    expect(top({})).toEqual(["sunset", "pasteis", "fado"]);
  });

  it("lets one vote change the plan, and says so", () => {
    expect(top({ sintra: 1 })).toEqual(["sunset", "pasteis", "sintra"]);
    expect(planChange(rankIdeas(IDEAS, {}), rankIdeas(IDEAS, { sintra: 1 }))).toMatch(/put “Day trip to the palaces of Sintra” on the plan, and “Fado dinner in Alfama” dropped off/);
    expect(planChange(rankIdeas(IDEAS, {}), rankIdeas(IDEAS, { sunset: 1 }))).toBeNull();
  });
});

describe("try it: splitting costs", () => {
  it("balances add up to nothing and the payments settle everyone", () => {
    const { net, transfers, total } = settle(STARTING_EXPENSES);
    expect(total).toBe(66000);
    expect(Object.values(net).reduce((a, b) => a + b, 0)).toBe(0);
    // Each of the four owes 165.00; Maya paid 540, Jonah 96, Priya 24.
    expect(net).toEqual({ you: -16500, maya: 37500, jonah: -6900, priya: -14100 });
    const after = { ...net };
    for (const t of transfers) {
      after[t.from as keyof typeof after] += t.cents;
      after[t.to as keyof typeof after] -= t.cents;
    }
    expect(Object.values(after).every((v) => v === 0)).toBe(true);
  });

  it("updates your balance when you add what you paid", () => {
    render(<TryIt />);
    fireEvent.click(screen.getByRole("tab", { name: /Split the costs/ }));
    expect(screen.getByTestId("your-balance").textContent).toBe("You owe €165.00");
    fireEvent.change(screen.getByLabelText("Amount (€)"), { target: { value: "120" } });
    fireEvent.submit(screen.getByRole("form", { name: "Add an expense" }));
    // You paid 120 and owe a quarter of it more: 165 + 30 - 120.
    expect(screen.getByTestId("your-balance").textContent).toBe("You owe €75.00");
    expect(within(screen.getByRole("list", { name: "Expenses" })).getAllByRole("listitem")).toHaveLength(4);
  });

  it("ticks and unticks the whole group at once, and follows the single boxes", () => {
    render(<TryIt />);
    fireEvent.click(screen.getByRole("tab", { name: /Split the costs/ }));
    const whole = screen.getByRole("checkbox", { name: "Whole group" }) as HTMLInputElement;
    const maya = screen.getByRole("checkbox", { name: "Maya" }) as HTMLInputElement;
    expect(whole.checked).toBe(true);
    fireEvent.click(whole);
    expect(whole.checked).toBe(false);
    expect(maya.checked).toBe(false);
    fireEvent.click(whole);
    expect(maya.checked).toBe(true);
    fireEvent.click(maya);
    expect(whole.checked).toBe(false);
  });

  it("asks for an amount it can read", () => {
    render(<TryIt />);
    fireEvent.click(screen.getByRole("tab", { name: /Split the costs/ }));
    fireEvent.change(screen.getByLabelText("Amount (€)"), { target: { value: "lots" } });
    fireEvent.submit(screen.getByRole("form", { name: "Add an expense" }));
    expect(screen.getByRole("alert").textContent).toMatch(/Type an amount/);
  });
});

describe("try it: the page", () => {
  it("re-ranks the ideas when you vote", () => {
    render(<TryIt />);
    fireEvent.click(screen.getByRole("button", { name: "Vote for Day trip to the palaces of Sintra" }));
    const rows = within(screen.getByRole("list", { name: "Ideas, best first" })).getAllByRole("listitem");
    expect(rows[2]!.dataset.testid).toBe("idea-sintra");
    expect(screen.getByTestId("plan-note").textContent).toMatch(/on the plan/);
  });
});
