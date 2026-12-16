import type { Attachment, Effort, Finish, Grounding, Place, Purpose, Source, Usage } from "./model";

/**
 * The seam between the Model and an AI provider. An adapter does exactly one round: one request to the model and
 * its reply. The Model runs the tool loop, budgets, deadline, retries and answer checking on top, the same for every
 * adapter (Gemini in production, scripted in tests).
 */
export interface ModelAdapter {
  /**
   * One request. Streams answer text through `onText` as it comes. Throws a RoundFailure when the provider fails;
   * stops when `signal` aborts.
   */
  round(request: RoundRequest, signal: AbortSignal, onText: (text: string) => void): Promise<RoundReply>;
}

export interface ToolCall {
  id: string;
  name: string;
  args: unknown;
}

export interface ToolResult {
  id: string;
  name: string;
  /** The tool's result (when it worked). */
  output?: unknown;
  /** What went wrong (when it didn't), for the model to read. */
  error?: string;
}

/** The conversation so far, oldest first. */
export type TranscriptEntry =
  | { role: "member"; parts: (string | Attachment)[] }
  /** A model turn. `carry` is the adapter's own record of it (opaque to the Model), sent back unchanged next round. */
  | { role: "model"; text: string; calls: ToolCall[]; carry?: unknown }
  /** One result for every call of the model turn before it. */
  | { role: "tool"; results: ToolResult[] };

export interface ToolDefinition {
  name: string;
  description: string;
  /** The arguments' JSON schema. */
  jsonSchema: Record<string, unknown>;
}

export interface RoundRequest {
  purpose: Purpose;
  instructions: string[];
  transcript: TranscriptEntry[];
  tools: ToolDefinition[];
  /** "none": the model must answer without calling tools. */
  toolChoice: "auto" | "none";
  ground: Grounding[];
  /** The answer's JSON schema, or null for plain text. */
  outputJsonSchema: Record<string, unknown> | null;
  effort: Effort | null;
  outputTokens: number;
  /** Milliseconds left before the request's deadline, or null when there is none. */
  remainingMs: number | null;
}

export interface RoundReply {
  /** The answer text of this round (without thoughts). */
  text: string;
  calls: ToolCall[];
  /** The adapter's record of this turn, echoed back unchanged in the next round's transcript. */
  carry?: unknown;
  finish: Finish;
  sources: Source[];
  places: Place[];
  /** Whether the model searched the web this round. */
  searched?: boolean;
  /** Optional features turned down during this round, now off for this purpose (each reported once). */
  degraded: string[];
  usage: Usage | null;
}

export type RoundFailureReason = "timeout" | "aborted" | "busy" | "unavailable" | "denied";

/** The provider failed. `retryable`: the same request may work if sent again (a dropped connection). */
export class RoundFailure extends Error {
  readonly reason: RoundFailureReason;
  readonly retryable: boolean;

  constructor(reason: RoundFailureReason, options: { message?: string; retryable?: boolean; cause?: unknown } = {}) {
    super(options.message ?? reason, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "RoundFailure";
    this.reason = reason;
    this.retryable = options.retryable ?? false;
  }
}
