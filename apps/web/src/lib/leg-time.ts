/** A leg's local departure and arrival times, which carry their own UTC offset. */

/** "2027-05-19T08:05+08:00" → { local: "2027-05-19T08:05", offset: "+08:00" } */
export function splitDateTime(value?: string | null): { local: string; offset: string | null } {
  if (!value) return { local: "", offset: null };
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::\d{2})?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!m) return { local: "", offset: null };
  return { local: m[1]!, offset: m[2] === "Z" ? "+00:00" : m[2]! };
}

export const joinDateTime = (local: string, offset: string) => (local ? `${local}${offset}` : null);

export function formatLegTime(value?: string | null): string {
  const { local } = splitDateTime(value);
  if (!local) return "";
  const [date, time] = local.split("T");
  const d = new Date(`${date}T00:00:00Z`);
  const day = d.toLocaleDateString("en-CA", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  return `${day} ${time}`;
}
