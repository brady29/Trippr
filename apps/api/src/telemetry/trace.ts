import { SpanKind, SpanStatusCode, trace, type Attributes, type Span } from "@opentelemetry/api";

/**
 * The API's one tracer. Without a provider registered (no OTEL_EXPORTER_OTLP_ENDPOINT, and in tests unless they set
 * one up), every span is a no-op that costs next to nothing.
 */
export const tracer = () => trace.getTracer("gadaboo-api");

/**
 * Span and attribute names. The AI ones follow OpenTelemetry's GenAI semantic conventions, so a trace backend that
 * knows them (Langfuse, Grafana, Honeycomb, Datadog) shows tokens, models and tool calls without setup. Ours are
 * prefixed "gadaboo.".
 */
export const ATTR = {
  operation: "gen_ai.operation.name",
  provider: "gen_ai.provider.name",
  agent: "gen_ai.agent.name",
  requestModel: "gen_ai.request.model",
  inputTokens: "gen_ai.usage.input_tokens",
  outputTokens: "gen_ai.usage.output_tokens",
  finishReasons: "gen_ai.response.finish_reasons",
  toolName: "gen_ai.tool.name",
  toolCallId: "gen_ai.tool.call.id",
  toolType: "gen_ai.tool.type",
  errorType: "error.type",
  costUsd: "gadaboo.ai.cost_usd",
  round: "gadaboo.ai.round",
  rounds: "gadaboo.ai.rounds",
  toolCalls: "gadaboo.ai.tool_calls",
  degraded: "gadaboo.ai.degraded",
} as const;

/**
 * Runs `work` inside a new active span, which ends when it settles. A thrown error is recorded on the span (with
 * `errorType` of it, when given) and thrown on.
 */
export async function inSpan<T>(
  name: string,
  options: { attributes?: Attributes; kind?: SpanKind; errorType?: (error: unknown) => string | undefined },
  work: (span: Span) => Promise<T>,
): Promise<T> {
  return tracer().startActiveSpan(name, { kind: options.kind ?? SpanKind.INTERNAL, ...(options.attributes ? { attributes: options.attributes } : {}) }, async (span) => {
    try {
      return await work(span);
    } catch (error) {
      markFailed(span, error, options.errorType?.(error));
      throw error;
    } finally {
      span.end();
    }
  });
}

/** Marks a span as failed: the exception, the error type, and an error status. */
export function markFailed(span: Span, error: unknown, errorType?: string) {
  if (error instanceof Error) span.recordException(error);
  span.setAttribute(ATTR.errorType, errorType ?? (error instanceof Error ? error.name : "error"));
  span.setStatus({ code: SpanStatusCode.ERROR, ...(error instanceof Error ? { message: error.message } : {}) });
}

/** Sets attributes on the span that is active now (an adapter naming its provider and model on the round's span). */
export function annotate(attributes: Attributes, name?: string) {
  const span = trace.getActiveSpan();
  if (!span) return;
  span.setAttributes(attributes);
  if (name) span.updateName(name);
}

const spent = new WeakMap<Span, number>();

/** Adds one AI call's cost to the active span's running total (a round can be more than one call). */
export function addCost(usd: number) {
  const span = trace.getActiveSpan();
  if (!span) return;
  const total = (spent.get(span) ?? 0) + usd;
  spent.set(span, total);
  span.setAttribute(ATTR.costUsd, Math.round(total * 1e6) / 1e6);
}
