# 0002. OpenTelemetry tracing with the GenAI conventions, off unless an endpoint is set

**Status:** accepted, 2026-12-16

## Context

Logs showed each AI call and each error, but not where one slow answer spent its time: which model round, which tool
call, which Cypher query. Sentry already handled errors.

## Decision

`src/telemetry/` sets up OpenTelemetry (the unified 3.x SDK) when `OTEL_EXPORTER_OTLP_ENDPOINT` is set and is never
loaded otherwise. It records a server span per request named by its route pattern, a client span per Cypher query, and
for AI an `invoke_agent` span per answer with a `chat` span per round and an `execute_tool` span per tool call. AI
attributes follow OpenTelemetry's GenAI semantic conventions, so any backend that knows them (Grafana, Honeycomb,
Langfuse, Datadog) charts tokens and models without setup. OTLP over HTTP keeps the choice of backend open.

What never goes on a span: prompts, answers, request bodies, query strings, raw paths and query parameters. Trip data
is private, and a trace backend is one more place it could leak.

## Consequences

- With tracing on, Sentry skips its own OpenTelemetry setup and only reports errors.
- The same per-answer tally that puts cost on spans feeds the Data page's "AI in use" panel.
- Not done: metrics and log correlation. Traces are enough to find a slow answer.
