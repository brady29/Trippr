/** A stand-in for the Anthropic SDK's streaming call: replies in order, every request kept. No network. */
import Anthropic from "@anthropic-ai/sdk";
import type { BetaContentBlock, BetaMessage, MessageCreateParamsBase } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { Claude } from "../src/ai/anthropic";

export type ClaudeReply = BetaMessage | Error;

/** A finished message with these blocks. */
export function message(content: BetaContentBlock[], stop_reason: BetaMessage["stop_reason"] = "end_turn", usage: Partial<BetaMessage["usage"]> = {}): BetaMessage {
  return {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-test",
    content: content as BetaContentBlock[],
    stop_reason,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, ...usage } as BetaMessage["usage"],
  } as BetaMessage;
}

export const textBlock = (text: string, citations: unknown[] | null = null) => ({ type: "text", text, citations }) as BetaContentBlock;

export const badRequest = (msg = "bad request") => new Anthropic.BadRequestError(400, { type: "error", error: { type: "invalid_request_error", message: msg } }, msg, new Headers());

export function claudeStub(replies: ClaudeReply[]): { claude: Claude; sent: MessageCreateParamsBase[]; options: { timeout?: number }[] } {
  const sent: MessageCreateParamsBase[] = [];
  const options: { timeout?: number }[] = [];
  const queue = [...replies];
  return {
    sent,
    options,
    claude: {
      stream(params, opts) {
        // A copy, as the request went out (the adapter builds a new array each round).
        sent.push(structuredClone(params));
        options.push({ ...(opts.timeout !== undefined ? { timeout: opts.timeout } : {}) });
        const reply = queue.shift() ?? new Error("no more replies");
        const listeners: ((t: string) => void)[] = [];
        return {
          on(_event: "text", listener: (t: string) => void) {
            listeners.push(listener);
            return this;
          },
          async finalMessage() {
            if (reply instanceof Error) throw reply;
            for (const block of reply.content) if (block.type === "text") for (const l of listeners) l(block.text);
            return reply;
          },
        };
      },
    },
  };
}
