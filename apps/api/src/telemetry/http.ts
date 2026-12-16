import { context, isSpanContextValid, propagation, SpanKind, SpanStatusCode, trace, type Span } from "@opentelemetry/api";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { markFailed, tracer } from "./trace";

const spans = new WeakMap<FastifyRequest, Span>();

/**
 * One server span per request, continuing the caller's trace when it sends a traceparent. The span is named by the
 * route pattern ("POST /trips/:id/assistant"), never the raw path: paths hold invite tokens, calendar feed secrets
 * and inbox tokens, and query strings can hold webhook secrets. The response says its trace id (x-trace-id) so a
 * report from a user can be found in the trace backend.
 */
export function traceRequests(app: FastifyInstance) {
  app.addHook("onRequest", (req, reply, done) => {
    const parent = propagation.extract(context.active(), req.headers);
    const span = tracer().startSpan(req.method, { kind: SpanKind.SERVER, attributes: { "http.request.method": req.method } }, parent);
    spans.set(req, span);
    const ids = span.spanContext();
    if (isSpanContextValid(ids)) void reply.header("x-trace-id", ids.traceId);
    // Everything after this hook (handlers, the database, the AI) runs inside the request's span.
    context.with(trace.setSpan(parent, span), done);
  });

  app.addHook("onError", (req, _reply, error, done) => {
    const span = spans.get(req);
    if (span) markFailed(span, error);
    done();
  });

  app.addHook("onResponse", (req, reply, done) => {
    const span = spans.get(req);
    if (span) {
      const route = req.routeOptions.url;
      if (route) {
        span.updateName(`${req.method} ${route}`);
        span.setAttribute("http.route", route);
      }
      span.setAttribute("http.response.status_code", reply.statusCode);
      if (reply.statusCode >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
      span.end();
      spans.delete(req);
    }
    done();
  });
}
