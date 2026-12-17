import { tasteBody, type MemberTaste, type Taste } from "@gadaboo/contracts";

/** The stored quiz, checked again on the way out (an old or hand-edited value never breaks a page). */
export function parseTaste(json: string | null | undefined): Taste | null {
  if (!json) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const parsed = tasteBody.safeParse(r);
  if (!parsed.success) return null;
  const { persona, skipped, ...answers } = parsed.data;
  return {
    ...answers,
    persona: persona || null,
    personaBy: r.personaBy === "you" || r.personaBy === "gadaboo" ? r.personaBy : persona ? "gadaboo" : null,
    skipped,
    updatedAt: typeof r.updatedAt === "string" ? r.updatedAt : "",
  };
}

/** Someone on a trip with their quiz (null when they never took it or skipped it). */
export interface PersonTaste {
  id: string;
  name: string;
  taste: Taste | null;
}

/** A quiz that says something (not skipped). */
export const answered = (t: Taste | null | undefined): t is Taste => Boolean(t && !t.skipped);

/** What other members may see of someone: the persona line, interests and pace. Never food notes or picks. */
export function publicTaste(p: PersonTaste): MemberTaste {
  const t = answered(p.taste) ? p.taste : null;
  return { id: p.id, name: p.name, persona: t?.persona ?? null, tags: t?.tags ?? [], pace: t?.pace ?? null };
}
