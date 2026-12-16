import { context, propagation, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchSpanProcessor, TraceIdRatioBasedSampler, ParentBasedSampler, TracerProvider, type SpanExporter, type SpanProcessor } from "@opentelemetry/sdk-trace";

export { ATTR, addCost, annotate, inSpan, markFailed, tracer } from "./trace";
export { traceRequests } from "./http";
export { traceQueries } from "./db";

export interface Telemetry {
  /** Sends what is still buffered and stops. */
  close(): Promise<void>;
}

export interface TelemetryOptions {
  /** Where spans go. Production: OTLP over HTTP to OTEL_EXPORTER_OTLP_ENDPOINT. Tests: an in-memory exporter. */
  exporter?: SpanExporter;
  /** Production batches; tests pass a simple processor to see each span as it ends. */
  processor?: (exporter: SpanExporter) => SpanProcessor;
  /** The share of traces kept (OTEL_TRACES_SAMPLER_ARG), 0 to 1. A caller's sampled traceparent is always followed. */
  ratio?: number;
  release?: string;
  environment?: string;
}

/**
 * Turns tracing on: one provider for the process, W3C traceparent in and out, and the async context that lets a span
 * follow a request through every await. Off (and never loaded) unless OTEL_EXPORTER_OTLP_ENDPOINT is set; the
 * exporter reads OTEL_EXPORTER_OTLP_HEADERS for a backend's key. Spans never carry request bodies, query strings,
 * raw paths (they can hold invite tokens and feed secrets), prompts or answers: only route patterns, timings, token
 * counts, models and outcomes.
 */
export function startTelemetry(options: TelemetryOptions = {}): Telemetry {
  const exporter = options.exporter ?? new OTLPTraceExporter();
  const provider = new TracerProvider({
    resource: resourceFromAttributes({
      "service.name": "gadaboo-api",
      ...(options.release ? { "service.version": options.release } : {}),
      ...(options.environment ? { "deployment.environment.name": options.environment } : {}),
    }),
    sampler: new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(options.ratio ?? 1) }),
    spanProcessors: [(options.processor ?? ((e) => new BatchSpanProcessor({ exporter: e })))(exporter)],
  });
  const contextManager = new AsyncLocalStorageContextManager().enable();
  context.setGlobalContextManager(contextManager);
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  trace.setGlobalTracerProvider(provider);
  return {
    async close() {
      await provider.shutdown();
      trace.disable();
      propagation.disable();
      context.disable();
    },
  };
}
