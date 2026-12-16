import { RoundFailure, type ModelAdapter, type RoundReply, type RoundRequest, type ToolCall, type ToolDefinition, type ToolResult, type TranscriptEntry } from "./adapter";
import { jsonSchemaOf, parseJsonText } from "./json";
import { ModelError, ToolError, type Answer, type AnswerRequest, type Logger, type Model, type ModelEvent, type Place, type Source, type AnyTool } from "./model";
import { ATTR, inSpan } from "../telemetry/trace";
import { tallyAnswer, type AnswerOutcome } from "./meter";

const DEFAULT_ROUNDS = 10;
const DEFAULT_OUTPUT_TOKENS = 8192;

/** What the model reads when a tool failed for a reason it can't do anything about. */
export const TOOL_FAILED = "That lookup failed.";
/** What the model reads for a call past the request's tool budget. */
export const limitReached = (max: number) => `That's the limit of ${max} lookups for this request. Answer with what you have.`;

/**
 * The Model on top of one adapter. Per request it runs the rounds: sends the transcript, streams text, runs the
 * tools the model asks for (arguments checked first, in parallel, exclusive ones alone afterwards), sends every
 * result back with the model's turn unchanged, and stops at the answer, which it parses and checks. Budgets force a
 * final answer: once the tool calls are spent, and on the last round, the model gets no tools. The deadline bounds
 * the whole request and each round is told how much of it is left.
 */
export function createModel(adapter: ModelAdapter, options: { log?: Logger; observe?: (outcome: AnswerOutcome) => void } = {}): Model {
  return {
    // One span per answer, with a span for each round (the adapter names its provider and model on it) and each tool
    // call under it. See telemetry/trace.ts for the attribute names. `observe` hears how every answer ended and what
    // it cost (the provider calls inside it report to the tally; see meter.ts).
    answer: (request) =>
      inSpan(
        `invoke_agent ${request.purpose}`,
        { attributes: { [ATTR.operation]: "invoke_agent", [ATTR.agent]: request.purpose }, errorType: (e) => (e instanceof ModelError ? e.reason : undefined) },
        async (span) => {
          const started = Date.now();
          const { usage, result } = tallyAnswer(() => run(adapter, request, options.log));
          const tell = (failed: string | null) => {
            try {
              options.observe?.({ purpose: request.purpose, failed, ms: Date.now() - started, ...usage });
            } catch (err) {
              options.log?.warn({ err }, "AI answer observer failed");
            }
          };
          try {
            const answer = await result;
            span.setAttributes({ [ATTR.rounds]: answer.rounds, [ATTR.toolCalls]: answer.toolCalls });
            tell(null);
            return answer;
          } catch (error) {
            // A caller stopping the request isn't the model failing.
            if (!(error instanceof ModelError && error.reason === "aborted")) tell(error instanceof ModelError ? error.reason : "unavailable");
            throw error;
          }
        },
      ),
  };
}

const errorTypeOf = (error: unknown) => (error instanceof ModelError ? error.reason : error instanceof RoundFailure ? error.reason : undefined);

const issueOf = (error: { issues: readonly { path: readonly PropertyKey[]; message: string }[] }) => {
  const issue = error.issues[0];
  if (!issue) return "unknown";
  return issue.path.length ? `${issue.path.map(String).join(".")}: ${issue.message}` : issue.message;
};

async function run<T>(adapter: ModelAdapter, req: AnswerRequest<T>, log: Logger | undefined): Promise<Answer<T>> {
  const emit = (event: ModelEvent) => req.on?.(event);
  const tools: AnyTool[] = req.tools ?? [];
  const byName = new Map(tools.map((t) => [t.name, t]));
  const definitions: ToolDefinition[] = tools.map((t) => ({ name: t.name, description: t.description, jsonSchema: jsonSchemaOf(t.input) }));
  const outputJsonSchema = req.output === "text" ? null : jsonSchemaOf(req.output);
  const maxRounds = Math.max(1, req.limits?.rounds ?? DEFAULT_ROUNDS);
  const maxCalls = req.limits?.toolCalls ?? Infinity;
  const transcript: TranscriptEntry[] = [
    ...(req.history ?? []).map((h): TranscriptEntry => (h.role === "member" ? { role: "member", parts: [h.text] } : { role: "model", text: h.text, calls: [] })),
    { role: "member", parts: typeof req.input === "string" ? [req.input] : [...req.input] },
  ];
  const sources = new Map<string, Source>();
  const places = new Map<string, Place>();
  const texts: string[] = [];
  const allText = () => texts.join("\n\n");
  let calls = 0;

  // One signal for the whole request: the caller's, or the deadline passing.
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort();
  req.signal?.addEventListener("abort", onAbort, { once: true });
  if (req.signal?.aborted) controller.abort();
  const timer =
    req.deadline === undefined
      ? null
      : setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, Math.max(0, req.deadline - Date.now()));
  const stopped = () => new ModelError(timedOut ? "timeout" : "aborted", { partialText: allText() });
  const stop = new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(stopped()), { once: true }));
  stop.catch(() => undefined);
  /** The work, or a ModelError as soon as the request is stopped (work that goes on afterwards is ignored). */
  const until = <R>(work: Promise<R>): Promise<R> => {
    work.catch(() => undefined);
    return Promise.race([work, stop]);
  };

  async function playRound(request: RoundRequest, round: number): Promise<RoundReply> {
    for (let attempt = 0; ; attempt++) {
      let emitted = false;
      try {
        return await until(
          adapter.round(request, controller.signal, (text) => {
            if (!text || controller.signal.aborted) return;
            emitted = true;
            emit({ type: "text", text, round });
          }),
        );
      } catch (error) {
        if (controller.signal.aborted) throw stopped();
        if (error instanceof ModelError) throw error;
        if (error instanceof RoundFailure) {
          // A dropped connection is worth one more try, unless part of the answer already went out.
          if (error.retryable && attempt === 0 && !emitted) continue;
          throw new ModelError(error.reason, { message: error.message, partialText: allText(), cause: error });
        }
        throw new ModelError("unavailable", { message: error instanceof Error ? error.message : String(error), partialText: allText(), cause: error });
      }
    }
  }

  async function runTools(list: ToolCall[]): Promise<ToolResult[]> {
    const results: ToolResult[] = new Array(list.length);
    const together: (() => Promise<void>)[] = [];
    const alone: (() => Promise<void>)[] = [];
    for (const [i, call] of list.entries()) {
      const reply = (r: { output: unknown } | { error: string }) => {
        results[i] = { id: call.id, name: call.name, ...r };
      };
      if (calls >= maxCalls) {
        reply({ error: limitReached(maxCalls) });
        continue;
      }
      calls++;
      const t = byName.get(call.name);
      if (!t) {
        reply({ error: `There is no tool called ${call.name}.` });
        continue;
      }
      const args = t.input.safeParse(call.args ?? {});
      if (!args.success) {
        reply({ error: `The arguments didn't fit ${call.name}: ${issueOf(args.error)}` });
        continue;
      }
      const go = () =>
        inSpan(`execute_tool ${t.name}`, { attributes: { [ATTR.operation]: "execute_tool", [ATTR.toolName]: t.name, [ATTR.toolCallId]: call.id, [ATTR.toolType]: "function" } }, async (span) => {
          emit({ type: "tool", name: t.name, label: t.label?.(args.data) ?? t.name });
          try {
            reply({ output: (await t.run(args.data, controller.signal)) ?? null });
          } catch (error) {
            span.setAttribute(ATTR.errorType, error instanceof ToolError ? "tool_error" : "tool_failed");
            if (error instanceof ToolError) reply({ error: error.message });
            else {
              // A lookup cut short because the caller stopped (or time ran out) isn't worth a warning.
              if (!controller.signal.aborted) log?.warn({ err: error, tool: t.name, purpose: req.purpose }, "AI tool failed");
              reply({ error: TOOL_FAILED });
            }
          }
        });
      (t.exclusive ? alone : together).push(go);
    }
    await until(Promise.all(together.map((go) => go())));
    for (const go of alone) await until(go());
    return results;
  }

  try {
    for (let round = 0; ; round++) {
      if (controller.signal.aborted) throw stopped();
      const remainingMs = req.deadline === undefined ? null : req.deadline - Date.now();
      if (remainingMs !== null && remainingMs <= 0) {
        timedOut = true;
        throw stopped();
      }
      const toolChoice = tools.length && round < maxRounds - 1 && calls < maxCalls ? "auto" : "none";
      const request: RoundRequest = {
        purpose: req.purpose,
        instructions: req.instructions,
        transcript: [...transcript],
        tools: definitions,
        toolChoice,
        ground: req.ground ?? [],
        outputJsonSchema,
        effort: req.effort ?? null,
        outputTokens: req.limits?.outputTokens ?? DEFAULT_OUTPUT_TOKENS,
        remainingMs,
      };
      emit({ type: "request", round });
      const started = Date.now();
      const reply = await inSpan("chat", { attributes: { [ATTR.operation]: "chat", [ATTR.round]: round }, errorType: errorTypeOf }, async (span) => {
        const r = await playRound(request, round);
        span.setAttributes({
          [ATTR.finishReasons]: [r.finish],
          [ATTR.toolCalls]: r.calls.length,
          ...(r.usage?.inputTokens != null ? { [ATTR.inputTokens]: r.usage.inputTokens } : {}),
          ...(r.usage?.outputTokens != null ? { [ATTR.outputTokens]: r.usage.outputTokens } : {}),
          ...(r.degraded.length ? { [ATTR.degraded]: r.degraded } : {}),
        });
        return r;
      });
      emit({ type: "round", ms: Date.now() - started, calls: reply.calls.length, finish: reply.finish, tokens: reply.usage });
      for (const feature of reply.degraded) emit({ type: "degraded", feature });
      if (reply.searched || reply.sources.some((s) => s.kind === "web")) emit({ type: "searching", round });
      for (const source of reply.sources) {
        if (sources.has(source.url)) continue;
        sources.set(source.url, source);
        emit({ type: "source", source });
      }
      for (const place of reply.places) if (!places.has(place.url)) places.set(place.url, place);
      if (reply.text) texts.push(reply.text);
      // Refused, cut off or malformed: stop here. A cut-off round's calls may be cut off too, so none of them run.
      if (reply.finish !== "done") throw new ModelError(reply.finish, { partialText: allText() });

      if (reply.calls.length && toolChoice === "auto") {
        const results = await runTools(reply.calls);
        transcript.push({ role: "model", text: reply.text, calls: reply.calls, ...(reply.carry === undefined ? {} : { carry: reply.carry }) }, { role: "tool", results });
        continue;
      }

      const answer = { text: allText(), sources: [...sources.values()], places: [...places.values()], rounds: round + 1, toolCalls: calls };
      if (req.output === "text") {
        if (!answer.text.trim()) throw new ModelError("empty");
        return { ...answer, value: answer.text as T };
      }
      if (!reply.text.trim()) throw new ModelError("empty", { partialText: answer.text });
      let json: unknown;
      try {
        json = parseJsonText(reply.text);
      } catch {
        throw new ModelError("unreadable", { message: "The answer wasn't valid JSON", partialText: answer.text });
      }
      const parsed = req.output.safeParse(json);
      if (!parsed.success) {
        const detail = issueOf(parsed.error);
        throw new ModelError("unreadable", { message: `The answer didn't match the expected shape: ${detail}`, detail, partialText: answer.text });
      }
      return { ...answer, value: parsed.data };
    }
  } finally {
    if (timer) clearTimeout(timer);
    req.signal?.removeEventListener("abort", onAbort);
  }
}
