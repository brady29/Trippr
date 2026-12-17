import { INTEREST_LABEL, PACE_LABEL, fallbackPersona, type Interest, type TripPace } from "@gadaboo/rules";
import { ModelError, type Model } from "../../ai";

/**
 * The persona line ("Night-market hunter who'd rather walk than queue"), written by the Model from someone's quiz. It
 * is shown to the whole trip, so the model never sees their food notes. Without a Model, or when it declines, the
 * plain line from the answers is used.
 */

export interface PersonaInput {
  pace: TripPace | null;
  tags: Interest[];
  /** The places they picked in "this or that", with what kind of place each is. */
  picked: { title: string; category: string | null }[];
  /** The places they passed on. */
  passed: { title: string; category: string | null }[];
  splurge: string[];
  save: string[];
}

export interface PersonaWriter {
  /** One line, or null when the model gave nothing usable. */
  write(input: PersonaInput): Promise<string | null>;
}

export const MAX_PERSONA = 120;

const SYSTEM = `You write one short persona line for a person in Gadaboo, a group trip planner, from their answers to a one-minute taste quiz. Their friends on the trip will see it.

- One line, at most 12 words, no full stop at the end, no quotation marks, no emoji, no dashes.
- Warm and specific, like a friend describing them: "Night-market hunter who'd rather walk than queue".
- Use what they picked; don't invent facts about them, and say nothing about food restrictions, health or money amounts.
- Plain words. Answer with the line only.`;

/** Tidies a model's line: one line, no quotes or dashes, a sane length. Null when nothing is left. */
export function cleanPersona(text: string | null | undefined): string | null {
  if (!text) return null;
  const line = text
    .split("\n")
    .map((l) => l.trim())
    .find(Boolean);
  if (!line) return null;
  const clean = line
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, "")
    .replace(/\s*[—–]\s*/g, ", ")
    .replace(/[.!]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (clean.length < 3) return null;
  return clean.length > MAX_PERSONA ? `${clean.slice(0, MAX_PERSONA - 1).replace(/\s+\S*$/, "")}` : clean;
}

export function personaPrompt(input: PersonaInput): string {
  const lines = [
    input.pace ? `Pace: ${PACE_LABEL[input.pace].title} (${PACE_LABEL[input.pace].detail})` : "",
    input.tags.length ? `Into: ${input.tags.map((t) => INTEREST_LABEL[t]).join(", ")}` : "",
    input.picked.length ? `Picked: ${input.picked.map((p) => `${p.title}${p.category ? ` (${p.category.replace(/_/g, " ")})` : ""}`).join("; ")}` : "",
    input.passed.length ? `Passed on: ${input.passed.map((p) => p.title).join("; ")}` : "",
    input.splurge.length ? `Would splurge on: ${input.splurge.join(", ")}` : "",
    input.save.length ? `Would save on: ${input.save.join(", ")}` : "",
  ].filter(Boolean);
  return `Their answers:\n${lines.join("\n") || "They skipped most questions."}\n\nWrite their persona line.`;
}

/** The persona writer on the Model (purpose "taste"): one short answer, no tools. */
export function createModelPersonaWriter(model: Model): PersonaWriter {
  return {
    async write(input) {
      try {
        const answer = await model.answer({
          purpose: "taste",
          instructions: [SYSTEM],
          input: personaPrompt(input),
          output: "text",
          effort: "low",
          limits: { rounds: 1, outputTokens: 2000 },
        });
        return cleanPersona(answer.text);
      } catch (error) {
        // Declined, cut off or empty: the plain line is used. Anything else (unreachable, busy) is the caller's to log.
        if (error instanceof ModelError && (error.reason === "refused" || error.reason === "cut_off" || error.reason === "malformed" || error.reason === "empty")) return null;
        throw error;
      }
    },
  };
}

/** The line from the answers alone. */
export const plainPersona = (input: Pick<PersonaInput, "pace" | "tags" | "splurge">) => fallbackPersona(input);
