import type { Taste } from "@gadaboo/contracts";
import { DIET_LABEL, EATING_LABEL, INTEREST_LABEL, PACE_LABEL, type Diet, type Interest } from "@gadaboo/rules";
import type { Repositories } from "../../repositories";
import { answered, parseTaste, type PersonTaste } from "./profile";

/**
 * The taste quiz in words, for the models: the agent's system prompt and the trip setup planner's brief. Pure text
 * helpers plus loaders that read the trip's members. Privacy (spec feature 6): other members see each person's
 * persona line and interests, never their food notes; allergies go to the agent only, never to the planner.
 */

const interests = (tags: readonly Interest[]) => tags.map((t) => INTEREST_LABEL[t].toLowerCase()).join(", ");
const diets = (diet: readonly Diet[]) => diet.map((d) => DIET_LABEL[d].toLowerCase()).join(", ");

/** The parts of one person's quiz anyone on the trip may know: persona, pace, interests. */
function publicLine(t: Taste): string[] {
  return [
    t.persona ? `"${t.persona}"` : "",
    t.pace ? `pace: ${PACE_LABEL[t.pace].title.toLowerCase()}` : "",
    t.tags.length ? `into: ${interests(t.tags)}` : "",
  ].filter(Boolean);
}

/** Food notes: what they won't eat, allergies (when `allergies`), how adventurous. */
function foodLine(t: Taste, allergies: boolean): string[] {
  return [
    t.diet.length ? `won't eat: ${diets(t.diet)}` : "",
    allergies && t.allergies ? `allergies: ${t.allergies}` : "",
    t.adventurousEating ? `eating: ${EATING_LABEL[t.adventurousEating].toLowerCase()}` : "",
  ].filter(Boolean);
}

const money = (t: Taste) =>
  [t.splurge.length ? `would splurge on ${t.splurge.join(", ")}` : "", t.save.length ? `would save on ${t.save.join(", ")}` : ""].filter(Boolean);

/**
 * What the agent knows about the member asking (private thread): their persona, pace, interests, diet, allergies and
 * how they like to be answered, and the other members' persona lines and interests only. Empty when nobody took the quiz.
 */
export function askerTasteText(people: readonly PersonTaste[], askerId: string): string {
  const me = people.find((p) => p.id === askerId);
  const lines: string[] = [];
  if (me && answered(me.taste)) {
    const t = me.taste;
    const about = [...publicLine(t), ...foodLine(t, true), ...money(t)];
    if (about.length) lines.push(`About ${me.name}, from their taste quiz: ${about.join("; ")}.`);
    if (t.diet.length || t.allergies) lines.push("When you suggest food, steer clear of what they won't eat and mention anything that may clash; never call a dish safe for an allergy.");
    if (t.tone === "short") lines.push(`${me.name} likes answers short and direct.`);
    if (t.tone === "chatty") lines.push(`${me.name} likes a chattier answer with a bit more detail.`);
  }
  const others = people.filter((p) => p.id !== askerId && answered(p.taste)).map((p) => `${p.name} (${publicLine(p.taste!).join("; ")})`);
  if (others.length) lines.push(`Others on the trip: ${others.join("; ")}.`);
  return lines.join("\n");
}

/**
 * Everyone's taste for when the agent speaks to the whole group (trip chat): persona, interests, diet and allergies.
 * The food notes are for choosing food, never to be repeated to the group.
 */
export function groupTasteText(people: readonly PersonTaste[]): string {
  const rows = people.filter((p) => answered(p.taste)).map((p) => `- ${p.name}: ${[...publicLine(p.taste!), ...foodLine(p.taste!, true)].join("; ") || "no answers"}`);
  if (!rows.length) return "";
  return [
    "Who's going, from their taste quizzes:",
    ...rows,
    "Use the food notes when you suggest places to eat, and mention anything that may clash, but don't list anyone's diet or allergies back to the group.",
  ].join("\n");
}

/** "Who's going" for the trip setup planner: persona, pace, interests and diet. Allergies are left out. */
export function plannerWhoIsGoing(people: readonly PersonTaste[]): { name: string; persona: string | null; pace: string | null; interests: string[]; diet: string[] }[] {
  return people
    .filter((p) => answered(p.taste))
    .map((p) => {
      const t = p.taste!;
      return {
        name: p.name,
        persona: t.persona,
        pace: t.pace ? PACE_LABEL[t.pace].title : null,
        interests: t.tags.map((x) => INTEREST_LABEL[x]),
        diet: t.diet.map((d) => DIET_LABEL[d]),
      };
    });
}

/** Everyone on a trip with their parsed quiz. */
export async function tripTastes(repos: Pick<Repositories, "taste">, tripId: string): Promise<PersonTaste[]> {
  return (await repos.taste.members(tripId)).map((m) => ({ id: m.id, name: m.name, taste: parseTaste(m.json) }));
}

/** The agent's taste section for one member asking on one trip; "" when nobody took the quiz or it can't be read. */
export async function assistantTasteSection(repos: Pick<Repositories, "taste">, tripId: string, askerId: string): Promise<string> {
  try {
    return askerTasteText(await tripTastes(repos, tripId), askerId);
  } catch {
    return "";
  }
}

/** The group section for an agent that speaks to everyone on the trip (for trip chat, feature 7). */
export async function groupTasteSection(repos: Pick<Repositories, "taste">, tripId: string): Promise<string> {
  try {
    return groupTasteText(await tripTastes(repos, tripId));
  } catch {
    return "";
  }
}
