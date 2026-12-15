/** A leg's local departure and arrival times, which carry their own UTC offset. */
import { tzOffsetMinutes } from "@gadaboo/rules";

/** Minutes east of UTC as "+09:00" or "-03:30". */
export function formatOffset(minutes: number): string {
  const abs = Math.abs(minutes);
  return `${minutes < 0 ? "-" : "+"}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

/**
 * The UTC offset of a place on a date, from its time zone ("Asia/Tokyo" on 2027-05-10 is "+09:00"), daylight
 * saving included. Null when the zone or the date isn't known, so the caller can fall back.
 */
export function offsetForZone(tz: string | null | undefined, date: string | null | undefined, time = "12:00"): string | null {
  if (!tz || !date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const minutes = tzOffsetMinutes(tz, date, /^\d{2}:\d{2}$/.test(time) ? time : "12:00");
  return minutes == null ? null : formatOffset(minutes);
}

/** Every UTC offset in civil use, west to east, for the picker: a trip can be anywhere. */
export const UTC_OFFSETS = [
  "-12:00", "-11:00", "-10:00", "-09:30", "-09:00", "-08:00", "-07:00", "-06:00", "-05:00", "-04:00", "-03:30", "-03:00", "-02:00", "-01:00",
  "+00:00", "+01:00", "+02:00", "+03:00", "+03:30", "+04:00", "+04:30", "+05:00", "+05:30", "+05:45", "+06:00", "+06:30", "+07:00", "+08:00",
  "+08:45", "+09:00", "+09:30", "+10:00", "+10:30", "+11:00", "+12:00", "+12:45", "+13:00", "+14:00",
];

/** The zone of the device, for the home end of a ticket (the traveller plans from home). */
export function deviceZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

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
