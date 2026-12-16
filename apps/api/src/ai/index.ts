/** The Model every AI feature asks, and the seam its providers plug into. See model.ts and adapter.ts. */
export { createModel } from "./runner";
export { tool, ModelError, ToolError } from "./model";
export type { AnyTool, Answer, AnswerRequest, Attachment, Effort, Grounding, HistoryTurn, Logger, Model, ModelErrorReason, ModelEvent, Place, Purpose, Source, Tool } from "./model";
export { RoundFailure } from "./adapter";
export type { ModelAdapter, RoundReply, RoundRequest, ToolCall, ToolResult, TranscriptEntry } from "./adapter";
