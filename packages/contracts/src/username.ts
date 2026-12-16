import { z } from "zod";

/**
 * A username is the person's handle on Gadaboo and the first half of their email address
 * (brady@trips.gadaboo.ca). So it follows the strictest of the two: lower case letters and digits, with dots,
 * dashes and underscores between them, and no "+" (that marks a trip: brady+japan@…).
 */
export const USERNAME_MIN = 3;
export const USERNAME_MAX = 30;

const SHAPE = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/;

/** Names mail servers, people or the company expect to mean something else. */
export const RESERVED_USERNAMES: ReadonlySet<string> = new Set([
  "abuse",
  "admin",
  "administrator",
  "api",
  "billing",
  "bounce",
  "bounces",
  "contact",
  "demo",
  "gadaboo",
  "help",
  "hello",
  "hostmaster",
  "inbox",
  "info",
  "legal",
  "mail",
  "mailer-daemon",
  "no-reply",
  "noreply",
  "postmaster",
  "privacy",
  "root",
  "security",
  "staff",
  "support",
  "system",
  "team",
  "trippr",
  "trips",
  "webmaster",
  "www",
]);

/** The same name however it was typed: trimmed and lower case. */
export const normalUsername = (name: string) => name.trim().toLowerCase();

/** Why a name can't be a username, in a sentence; null when it can. */
export function usernameProblem(raw: string): string | null {
  const name = normalUsername(raw);
  if (name.length < USERNAME_MIN) return `Usernames are at least ${USERNAME_MIN} characters.`;
  if (name.length > USERNAME_MAX) return `Usernames are at most ${USERNAME_MAX} characters.`;
  if (!SHAPE.test(name) || name.includes("..")) {
    return "Use letters, numbers, and dots, dashes or underscores between them.";
  }
  if (RESERVED_USERNAMES.has(name)) return "That one is reserved. Try another.";
  return null;
}

export const usernameSchema = z
  .string()
  .transform(normalUsername)
  .superRefine((name, ctx) => {
    const problem = usernameProblem(name);
    if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
  });

/** Whether a username is free, for the sign-up form to check as someone types. */
export interface UsernameCheck {
  username: string;
  available: boolean;
  /** Why it can't be used, when it can't. */
  problem: string | null;
}
