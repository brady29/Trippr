import type { z } from "zod/v4";

/**
 * The Model: one way for every AI feature to ask the AI something. A feature says what it wants (instructions, the
 * input, the answer's shape, tools it may call, grounding, limits, a deadline) and gets a checked answer back, or a
 * ModelError with a reason. The tool loop, budgets, the deadline, retries and JSON checking live behind this
 * interface; the provider (Gemini, or a scripted one in tests) sits behind the ModelAdapter seam in adapter.ts.
 */
export interface Model {
  answer<T>(request: AnswerRequest<T>): Promise<Answer<T>>;
}

/** Which feature is asking. It picks the model name inside the adapter, tags logs and keys downgrade memory. */
export type Purpose = "assistant" | "planner" | "inbox" | "lookup" | "seed" | "camera" | "guide" | "taste";

/** How hard the model thinks before answering. */
export type Effort = "minimal" | "low" | "medium" | "high";

/** Grounding the model may use: web search, map search, and reading pages it is given or finds. */
export type Grounding = "web" | "maps" | "pages";

/** A file sent with the input, as base64: a document, a photo, or a voice clip. */
export interface Attachment {
  mediaType: "application/pdf" | "image/jpeg" | "image/png" | "image/webp" | "image/gif" | "image/heic" | "audio/webm" | "audio/mp4" | "audio/ogg" | "audio/mpeg" | "audio/wav";
  data: string;
  name?: string;
}

/**
 * A page or place the model's web or map search actually showed: the only thing a link from the AI may be trusted
 * on. web: a search result; page: a page the model read; maps: a map place.
 */
export interface Source {
  kind: "web" | "page" | "maps";
  /** The link as the search gave it: the page itself, or for some web results the search's own redirect to it. */
  url: string;
  /** False when `url` is the search provider's redirect rather than the page itself. */
  direct: boolean;
  title: string | null;
  /** The site's home page, when the search named the site. */
  site: string | null;
  /** The part of the answer this source backs, when the model says. */
  citedText: string | null;
}

/** A place map grounding returned. */
export interface Place {
  title: string;
  url: string;
  placeId: string | null;
}

export interface HistoryTurn {
  role: "member" | "model";
  text: string;
}

/** A function the model may call. Build one with tool(). */
export interface Tool<A = unknown> {
  name: string;
  description: string;
  /** The arguments' shape: the model is shown it, and every call is checked against it before `run`. */
  input: z.ZodType<A>;
  /** The result goes back to the model as JSON. Throw a ToolError to tell the model what went wrong. */
  run(args: A, signal: AbortSignal): Promise<unknown>;
  /** A short line for progress ("Looking up Kyoto"); the tool's name when there is none. */
  label?(args: A): string;
  /** Runs alone, after the round's other calls, in call order (for tools that write or must not overlap). */
  exclusive?: boolean;
}

/** A tool of any argument type, as a request lists them (each one's own type is checked where it is built). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a list of tools with different argument types
export type AnyTool = Tool<any>;

/** A tool, with its argument type taken from its input schema. */
export function tool<A>(definition: Tool<A>): Tool<A> {
  return definition;
}

export type Finish = "done" | "refused" | "cut_off" | "malformed";

export interface Usage {
  inputTokens: number | null;
  thoughtTokens: number | null;
  outputTokens: number | null;
}

/** What happens while an answer is worked out, as it happens. */
export type ModelEvent =
  /** A request to the model is about to go out (round 0 is the first). */
  | { type: "request"; round: number }
  /** Answer text, as it streams. */
  | { type: "text"; text: string; round: number }
  /** The model searched the web this round. */
  | { type: "searching"; round: number }
  /** A source the model was shown, once per link. */
  | { type: "source"; source: Source }
  /** A tool call is about to run. */
  | { type: "tool"; name: string; label: string }
  /** An optional feature (such as map grounding) was turned down and is now off for this purpose. */
  | { type: "degraded"; feature: string }
  /** A round finished: how long it took, how many calls it asked for, how it ended and what it used. */
  | { type: "round"; ms: number; calls: number; finish: Finish; tokens: Usage | null };

export interface AnswerRequest<T> {
  purpose: Purpose;
  /** Joined in order: put the text that never changes first, so the provider can cache it. */
  instructions: string[];
  history?: HistoryTurn[];
  input: string | (string | Attachment)[];
  /** A zod schema: the answer is asked for as JSON of that shape, then parsed and checked. "text": plain text. */
  output: z.ZodType<T> | "text";
  tools?: AnyTool[];
  /** Best effort: grounding the provider turns down is dropped, never an error. */
  ground?: Grounding[];
  limits?: {
    /** Model requests, tool rounds and the answer together (default 10). The last one always has tools off. */
    rounds?: number;
    /** Tool calls in all (default no limit). */
    toolCalls?: number;
    /** Most tokens one answer may use (default 8192). */
    outputTokens?: number;
  };
  effort?: Effort;
  /** When the whole request must be done by, as epoch milliseconds. */
  deadline?: number;
  signal?: AbortSignal;
  on?: (event: ModelEvent) => void;
}

export interface Answer<T> {
  /** The checked answer (the text itself for "text"). */
  value: T;
  /** All the answer text, every round's in order. */
  text: string;
  sources: Source[];
  places: Place[];
  rounds: number;
  toolCalls: number;
}

export type ModelErrorReason =
  /** The model declined (safety and similar). */
  | "refused"
  /** The answer ran past its token limit. */
  | "cut_off"
  /** The model's answer or tool call was malformed. */
  | "malformed"
  /** The answer wasn't the JSON asked for. */
  | "unreadable"
  /** No answer text came back. */
  | "empty"
  /** The deadline passed. */
  | "timeout"
  /** The caller's signal aborted. */
  | "aborted"
  /** Rate limited or overloaded. */
  | "busy"
  /** The provider couldn't be reached or failed. */
  | "unavailable"
  /** The provider refused the credentials or the project. */
  | "denied";

const DEFAULT_MESSAGES: Record<ModelErrorReason, string> = {
  refused: "The model declined to answer",
  cut_off: "The answer was cut off",
  malformed: "The model's answer was malformed",
  unreadable: "The answer wasn't in the expected shape",
  empty: "No answer came back",
  timeout: "The model took too long",
  aborted: "Stopped",
  busy: "The model is busy",
  unavailable: "The model couldn't be reached",
  denied: "The model refused the request",
};

export class ModelError extends Error {
  readonly reason: ModelErrorReason;
  /** Text the model had already streamed when it failed. */
  readonly partialText?: string;
  /** For "unreadable": what didn't fit, when it was valid JSON of the wrong shape. */
  readonly detail?: string;

  constructor(reason: ModelErrorReason, options: { message?: string; partialText?: string; detail?: string; cause?: unknown } = {}) {
    super(options.message ?? DEFAULT_MESSAGES[reason], options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "ModelError";
    this.reason = reason;
    if (options.partialText) this.partialText = options.partialText;
    if (options.detail) this.detail = options.detail;
  }
}

/** Thrown by a tool: its message goes back to the model. Any other error becomes "That lookup failed." (and is logged). */
export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolError";
  }
}

export interface Logger {
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
}
