import { describe, expect, it } from "vitest";
import { dueState, isComplete, isOpenFor, sortTodos, suggestedTodos, type TodoState } from "../src/todos";

const todo = (over: Partial<TodoState>): TodoState => ({ id: "t", title: "x", scope: "group", due: null, assignee: null, done: false, doneBy: [], ...over });

describe("to-dos", () => {
  it("is complete once for the group, or when every member has done theirs", () => {
    expect(isComplete(todo({ done: true }), ["a", "b"])).toBe(true);
    expect(isComplete(todo({ scope: "each", doneBy: ["a"] }), ["a", "b"])).toBe(false);
    expect(isComplete(todo({ scope: "each", doneBy: ["a", "b"] }), ["a", "b"])).toBe(true);
    expect(isComplete(todo({ scope: "each" }), [])).toBe(false);
  });

  it("knows what's still on each person's plate", () => {
    expect(isOpenFor(todo({ assignee: "a" }), "a")).toBe(true);
    expect(isOpenFor(todo({ assignee: "a" }), "b")).toBe(false);
    expect(isOpenFor(todo({}), "b")).toBe(true);
    expect(isOpenFor(todo({ scope: "each", doneBy: ["b"] }), "b")).toBe(false);
  });

  it("says how close the due date is", () => {
    expect(dueState("2027-05-01", "2027-05-02")).toBe("overdue");
    expect(dueState("2027-05-02", "2027-05-02")).toBe("today");
    expect(dueState("2027-05-08", "2027-05-02")).toBe("soon");
    expect(dueState("2027-06-01", "2027-05-02")).toBe("later");
    expect(dueState(null, "2027-05-02")).toBe("none");
  });

  it("sorts open ones by due date before finished ones", () => {
    const list = sortTodos(
      [todo({ id: "done", done: true, due: "2027-01-01" }), todo({ id: "late", due: "2027-04-01" }), todo({ id: "nodate" }), todo({ id: "early", due: "2027-03-01" })],
      ["a"],
    );
    expect(list.map((t) => t.id)).toEqual(["early", "late", "nodate", "done"]);
  });

  it("suggests the usual list, and more for China and Japan rail", () => {
    const base = suggestedTodos({ countries: ["JP"], startDate: "2027-05-10", returnDate: "2027-06-19", hasFlights: true, japanRail: false });
    expect(base.map((t) => t.title)).toContain("Travel insurance");
    expect(base.find((t) => t.title.startsWith("Passport"))).toMatchObject({ scope: "each", due: "2027-02-09" });
    const china = suggestedTodos({ countries: ["JP", "CN"], startDate: "2027-05-10", returnDate: "2027-06-19", hasFlights: true, japanRail: true });
    expect(china.map((t) => t.title)).toEqual(expect.arrayContaining(["A VPN that works in mainland China", "Decide on a Japan Rail Pass"]));
    expect(china.length).toBeGreaterThan(base.length);
  });

  it("suggests the visas and arrival forms the route's countries need", () => {
    const titles = (countries: string[], startDate = "2027-05-10") => suggestedTodos({ countries, startDate, returnDate: "2027-06-19", hasFlights: false, japanRail: false }).map((t) => t.title);
    expect(titles(["VN", "LA", "LK"])).toEqual(expect.arrayContaining(["Vietnam e-visa", "Laos eVisa or visa on arrival", "Sri Lanka ETA"]));
    // One line for all the arrival forms, naming the countries that have one.
    const forms = suggestedTodos({ countries: ["JP", "TH", "MY", "ID"], startDate: "2027-05-10", returnDate: "2027-06-19", hasFlights: false, japanRail: false }).find((t) => t.title.startsWith("Know the arrival forms"))!;
    expect(forms.title).toBe("Know the arrival forms: Thailand, Malaysia, Indonesia");
    expect(forms.notes).toContain("Thailand: TDAC, within 3 days before");
    expect(forms.due).toBe("2027-05-07");
    expect(titles(["JP"]).some((t) => t.startsWith("Know the arrival forms"))).toBe(false);
    // Canadians are exempt from the K-ETA until the end of 2027.
    expect(titles(["KR"])).not.toContain("K-ETA for South Korea (if required)");
    expect(titles(["KR"], "2028-03-01")).toContain("K-ETA for South Korea (if required)");
  });
});
