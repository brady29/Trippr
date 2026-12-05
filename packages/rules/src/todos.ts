import { addDays, daysBetween, shortDate } from "./dates";

/**
 * Trip to-dos: the "before we go" list. A to-do is either done once for the
 * group (book the insurance) or by everyone (check your passport), and can
 * have someone it's assigned to and a due date.
 */

export type TodoScope = "group" | "each";

export interface TodoState {
  id: string;
  title: string;
  scope: TodoScope;
  due: string | null;
  assignee: string | null;
  /** Group to-dos: done or not. */
  done: boolean;
  /** Each-person to-dos: who has done theirs. */
  doneBy: readonly string[];
}

/** Whether a to-do is finished: once for the group, or by every member listed. */
export function isComplete(t: Pick<TodoState, "scope" | "done" | "doneBy">, members: readonly string[]): boolean {
  if (t.scope === "group") return t.done;
  return members.length > 0 && members.every((m) => t.doneBy.includes(m));
}

/** Whether `userId` still has something to do on it. */
export function isOpenFor(t: Pick<TodoState, "scope" | "done" | "doneBy" | "assignee">, userId: string): boolean {
  if (t.scope === "each") return !t.doneBy.includes(userId);
  return !t.done && (t.assignee === null || t.assignee === userId);
}

export type DueState = "overdue" | "today" | "soon" | "later" | "none";

export function dueState(due: string | null, today: string, soonDays = 7): DueState {
  if (!due) return "none";
  const d = daysBetween(today, due);
  if (d < 0) return "overdue";
  if (d === 0) return "today";
  return d <= soonDays ? "soon" : "later";
}

/** Open first, then by due date (no date last), then by title. */
export function sortTodos<T extends TodoState>(todos: readonly T[], members: readonly string[]): T[] {
  return [...todos].sort((a, b) => {
    const ca = isComplete(a, members);
    const cb = isComplete(b, members);
    if (ca !== cb) return ca ? 1 : -1;
    if ((a.due ?? "9999") !== (b.due ?? "9999")) return (a.due ?? "9999").localeCompare(b.due ?? "9999");
    return a.title.localeCompare(b.title);
  });
}

export interface TodoSuggestion {
  title: string;
  scope: TodoScope;
  /** Days before the trip starts it should be done by. */
  daysBefore: number;
  notes?: string;
}

/** The last day Canadian passports are exempt from South Korea's K-ETA (Government of Canada, checked 2026-12-05). */
const K_ETA_WAIVED_UNTIL = "2027-12-31";

/** Arrival forms filed online shortly before landing, by country (checked 2026-12-05; see seed/countries.json for sources). */
const ARRIVAL_FORMS: Record<string, string> = {
  CN: "China: arrival card, online or at the airport",
  TW: "Taiwan: Arrival Card, within 3 days before",
  KR: "South Korea: e-Arrival Card, within 3 days before",
  TH: "Thailand: TDAC, within 3 days before",
  KH: "Cambodia: e-Arrival, within 7 days before",
  LA: "Laos: arrival form, within 3 days before",
  MY: "Malaysia: MDAC, within 3 days before",
  SG: "Singapore: SG Arrival Card, within 3 days before",
  PH: "Philippines: eTravel, within 72 hours before",
  ID: "Indonesia: All Indonesia declaration, within 72 hours before",
  LK: "Sri Lanka: arrival card, within 3 days before",
  MV: "Maldives: IMUGA declaration, within 96 hours before",
};

/** Things nearly every trip abroad needs, and a few that depend on where the route goes. */
export function suggestedTodos(input: { countries: readonly string[]; startDate: string; returnDate: string; hasFlights: boolean; japanRail: boolean }): (TodoSuggestion & { due: string })[] {
  const list: TodoSuggestion[] = [
    { title: "Passport valid for six months after we're home", scope: "each", daysBefore: 90, notes: `Valid until at least ${shortDate(addDays(input.returnDate, 183))}.` },
    { title: "Travel insurance", scope: "each", daysBefore: 30 },
    { title: "Tell the bank and card company about the trip", scope: "each", daysBefore: 7 },
    { title: "eSIM or roaming plan for each country", scope: "each", daysBefore: 7 },
    { title: "Save the trip for offline on your phone", scope: "each", daysBefore: 2, notes: "On the trip's Home page, under Offline. Then the itinerary, tickets and expenses open with no signal." },
  ];
  if (input.countries.includes("CN")) {
    list.push(
      { title: "Check China entry: visa-free days or a visa", scope: "each", daysBefore: 45, notes: "The route editor's checks count the visa-free days for each entry." },
      { title: "Set up Alipay or WeChat Pay with a foreign card", scope: "each", daysBefore: 14 },
      { title: "A VPN that works in mainland China", scope: "each", daysBefore: 7, notes: "Google, WhatsApp and many western apps are blocked there." },
    );
  }
  if (input.countries.includes("VN")) {
    list.push({ title: "Vietnam e-visa", scope: "each", daysBefore: 21, notes: "At evisa.gov.vn. It takes about 3 working days and can't be corrected once sent." });
  }
  if (input.countries.includes("KH")) list.push({ title: "Cambodia e-visa or visa on arrival", scope: "each", daysBefore: 21 });
  if (input.countries.includes("LA")) list.push({ title: "Laos eVisa or visa on arrival", scope: "each", daysBefore: 21, notes: "On arrival: a passport photo and US dollars in cash." });
  if (input.countries.includes("ID")) list.push({ title: "Indonesia visa on arrival or e-VOA", scope: "each", daysBefore: 14 });
  if (input.countries.includes("LK")) list.push({ title: "Sri Lanka ETA", scope: "each", daysBefore: 14, notes: "At eta.gov.lk, before you fly." });
  // Canadians don't need a K-ETA until the end of 2027; other passports, and later trips, might.
  if (input.countries.includes("KR") && input.startDate > K_ETA_WAIVED_UNTIL) list.push({ title: "K-ETA for South Korea (if required)", scope: "each", daysBefore: 21 });
  const forms = input.countries.filter((iso) => ARRIVAL_FORMS[iso]).map((iso) => ARRIVAL_FORMS[iso]!);
  if (forms.length) {
    list.push({
      title: `Know the arrival forms: ${forms.map((f) => f.split(":")[0]).join(", ")}`,
      scope: "each",
      daysBefore: 3,
      notes: `Each is filed online a few days before you land there, not before the trip. ${forms.join(". ")}.`,
    });
  }
  if (input.japanRail) list.push({ title: "Decide on a Japan Rail Pass", scope: "group", daysBefore: 30, notes: "Worth it only with several long Shinkansen rides in one week or two." });
  if (input.hasFlights) list.push({ title: "Check in online and pick seats together", scope: "group", daysBefore: 1 });
  return list.map((t) => ({ ...t, due: addDays(input.startDate, -t.daysBefore) }));
}
