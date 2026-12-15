/**
 * The read-only account behind "Look around a sample trip first". Anyone on the internet can be it, so it only ever
 * opens the made-up sample trip (seed/demo-trip.json, invented people and plans) and is taken off any other trip.
 * There it is a visitor, not one of the group: it is left out of the member list, the expense ledger, to-do assignees
 * and "who is here", and it is shown members by first name and initial only ("Ada L.").
 */
export const DEMO_USER_ID = "demo_viewer";

/** "Ada Lovelace" becomes "Ada L."; a single name is kept as it is. */
export function demoName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return name.trim();
  return `${parts[0]} ${parts[parts.length - 1]![0]!.toUpperCase()}.`;
}

/** Names as the demo account may see them; everyone else sees them unchanged. */
export function namesFor<T extends { name: string }>(viewer: { isDemo: boolean }, people: T[]): T[] {
  return viewer.isDemo ? people.map((p) => ({ ...p, name: demoName(p.name) })) : people;
}
