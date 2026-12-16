import { ThinkingLevel } from "@google/genai";
import { INTEREST_LABEL, PACE_LABEL, fallbackPersona, type Interest, type TripPace } from "@gadaboo/rules";
import { blocked, createDowngrades, textOf, THINKING_LEVEL, type Gemini } from "../gemini/client";

/**
 * The persona line ("Night-market hunter who'd rather walk than queue"), written by Gemini from someone's quiz. It is
 * shown to the whole trip, so the model never sees their food notes. Without Gemini, or when it fails, the plain
 * line from the answers is used.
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

export function createGeminiPersonaWriter(gemini: Gemini, options: { model: string }): PersonaWriter {
  const downgrades = createDowngrades([THINKING_LEVEL]);
  return {
    async write(input) {
      const response = await downgrades.send(
        { systemInstruction: SYSTEM, thinkingConfig: { thinkingLevel: ThinkingLevel.LOW }, maxOutputTokens: 2000, temperature: 0.9 },
        (config) => gemini.client.models.generateContent({ model: options.model, contents: [{ role: "user", parts: [{ text: personaPrompt(input) }] }], config }),
      );
      const candidate = response.candidates?.[0];
      if (response.promptFeedback?.blockReason || blocked(candidate?.finishReason)) return null;
      return cleanPersona(textOf(candidate?.content?.parts));
    },
  };
}

/** The line from the answers alone. */
export const plainPersona = (input: Pick<PersonaInput, "pace" | "tags" | "splurge">) => fallbackPersona(input);
