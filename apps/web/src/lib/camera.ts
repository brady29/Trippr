import { CAMERA_UPLOAD, MB, type CameraItem, type CameraMode } from "@gadaboo/contracts";

/** The camera page's logic (spec feature 8), kept apart from the page so it can be tested. */

/** The longest a stop's notes can be (patchStopBody). */
export const STOP_NOTES_MAX = 2000;

/** The camera page, for a trip when there is one. */
export const cameraHref = (tripId?: string | null) => (tripId ? `/camera?trip=${encodeURIComponent(tripId)}` : "/camera");

/** Whether the trip is on today: from its start date to the current route's return date, both included. */
export function tripIsOn(startDate: string | null | undefined, returnDate: string | null | undefined, today: string): boolean {
  if (!startDate || !returnDate) return false;
  return startDate <= today && today <= returnDate;
}

/** The form POST /camera takes. Empty fields are left out. */
export function cameraForm(photo: File, fields: { mode: CameraMode; to?: string | null; place?: string | null; question?: string | null }): FormData {
  const form = new FormData();
  form.append("mode", fields.mode);
  for (const key of ["to", "place", "question"] as const) {
    const v = fields[key]?.trim();
    if (v) form.append(key, v);
  }
  form.append("photo", photo, photo.name || "photo.jpg");
  return form;
}

/** Why this photo can't be sent, or null. Checked after it is made smaller. */
export function photoProblem(file: Pick<File, "size" | "type" | "name"> | null): string | null {
  if (!file) return "Take a photo or choose one.";
  if (file.size > CAMERA_UPLOAD.maxBytes) return `That photo is too big. Photos can be up to ${CAMERA_UPLOAD.maxBytes / MB} MB.`;
  if (file.type && !file.type.startsWith("image/")) return "That isn't a photo.";
  return null;
}

/** A dish as one line of a stop's notes: "Kung pao chicken (宫保鸡丁): chicken with peanuts. Contains peanuts." */
export function dishLine(item: Pick<CameraItem, "original" | "translated" | "note" | "flags">): string {
  const name = item.translated && item.translated !== item.original ? `${item.translated} (${item.original})` : item.original || item.translated;
  const flags = item.flags.map((f) => f.text).join(", ");
  const parts = [item.note?.replace(/\.$/, ""), flags].filter(Boolean).join(". ");
  return `Menu: ${name}${parts ? `: ${parts}.` : ""}`.replace(/\s+/g, " ").trim();
}

/** The stop's notes with the line added at the end, or null when it wouldn't fit. Adding the same line twice does nothing. */
export function appendNote(existing: string | null | undefined, line: string, max = STOP_NOTES_MAX): string | null {
  const current = (existing ?? "").trimEnd();
  if (current.split("\n").some((l) => l.trim() === line.trim())) return current;
  const next = current ? `${current}\n${line}` : line;
  return next.length <= max ? next : null;
}

/** "Chengdu, China", to help What's this; never coordinates. */
export const placeHint = (city: { name: string; countryName?: string | null } | null | undefined) =>
  city ? [city.name, city.countryName].filter(Boolean).join(", ") : null;

/** The languages this browser reads, best first. */
export function browserLanguages(nav: Pick<Navigator, "languages" | "language"> | undefined = typeof navigator === "undefined" ? undefined : navigator): string[] {
  if (!nav) return [];
  return nav.languages?.length ? [...nav.languages] : nav.language ? [nav.language] : [];
}
