import type { AssistantEvent, AssistantThread, AssistantTurn } from "@gadaboo/contracts";

/**
 * The Assistant's answer while it is still arriving: the Member's question and what has streamed in so far. Each
 * event from the stream makes the next one; the panel only draws it. No React and no requests in here.
 */
export interface PendingAnswer {
  /** What was asked. Empty for a voice message until its words come back. */
  question: string;
  /** How it was asked, when not typed. */
  input?: AssistantTurn["input"];
  /** A voice message whose words haven't come back yet. */
  listening: boolean;
  /** The photo sent, shown in the bubble while the answer streams. */
  photo: string | null;
  /** The answer's words so far. */
  text: string;
  /** What the Assistant has looked at so far, one line each. */
  tools: string[];
  /** The Assistant said it couldn't answer (nothing heard in a voice message, the model failed). */
  error: string | null;
  /** The answer is complete: the turn as the server stored it, with its Proposals and changes. */
  done: { turn: AssistantTurn; usedToday: number } | null;
}

/** A question just sent, with nothing back yet. */
export function pendingAnswer(question: string, how: { voice?: boolean; photo?: string | null } = {}): PendingAnswer {
  const input: AssistantTurn["input"] = how.voice ? "voice" : how.photo ? "photo" : undefined;
  return {
    // A voice message stands for what was heard, which comes back first.
    question: how.voice ? "" : question,
    ...(input ? { input } : {}),
    listening: Boolean(how.voice),
    photo: how.voice ? null : (how.photo ?? null),
    text: "",
    tools: [],
    error: null,
    done: null,
  };
}

/** The pending answer after one more event from the stream. */
export function afterEvent(pending: PendingAnswer, event: AssistantEvent): PendingAnswer {
  switch (event.type) {
    case "transcript":
      return { ...pending, question: event.text, listening: false };
    case "text":
      return { ...pending, text: pending.text + event.text };
    case "tool":
      return { ...pending, tools: [...pending.tools, event.label] };
    case "error":
      return { ...pending, error: event.message };
    case "done":
      return { ...pending, done: { turn: event.turn, usedToday: event.usedToday } };
  }
}

/** One frame's data from the Assistant's stream, as the event it carries. */
export const readEvent = (data: string) => JSON.parse(data) as AssistantEvent;

/** The conversation with a finished answer added: the question as asked (or heard), then the stored turn. */
export function withAnswer(thread: AssistantThread | undefined, pending: PendingAnswer): AssistantThread | undefined {
  if (!thread || !pending.done) return thread;
  const { turn, usedToday } = pending.done;
  const asked: AssistantTurn = { role: "user", text: pending.question, at: turn.at, ...(pending.input ? { input: pending.input } : {}) };
  return { ...thread, usedToday, turns: [...thread.turns, asked, turn] };
}

/** Whether the finished answer changed the plan itself (changes made straight away, not Proposals waiting). */
export const changedThePlan = (pending: PendingAnswer) => Boolean(pending.done?.turn.changes?.length);
