import type { TodoScope } from "@gadaboo/rules";
import { z } from "zod";
import { isoDate } from "./schemas";

export const todoBody = z.object({
  title: z.string().trim().min(1).max(120),
  notes: z.string().trim().max(500).optional(),
  /** "group": done once for everyone; "each": every member ticks their own. */
  scope: z.enum(["group", "each"]).default("group"),
  due: isoDate.nullish(),
  /** A member's id; group to-dos only. */
  assignee: z.string().min(1).max(64).nullish(),
});
export type TodoBody = z.input<typeof todoBody>;

export const todoPatchBody = todoBody.partial();
export type TodoPatchBody = z.input<typeof todoPatchBody>;

/** Tick or untick: a group to-do for everyone, an each-person one for the caller. */
export const todoCheckBody = z.object({ done: z.boolean() });

export interface TodoView {
  id: string;
  title: string;
  notes: string | null;
  scope: TodoScope;
  due: string | null;
  assignee: string | null;
  done: boolean;
  /** Each-person to-dos: the members who have done theirs. */
  doneBy: string[];
  /** Who ticked a group to-do, and when. */
  doneAt: string | null;
  completedBy: string | null;
  createdBy: string;
  createdAt: string;
}

export interface TodosView {
  tripId: string;
  members: { id: string; name: string }[];
  todos: TodoView[];
  canEdit: boolean;
  /** Suggestions for this trip that aren't on the list yet. */
  suggestions: { title: string; scope: TodoScope; due: string; notes?: string }[];
}
