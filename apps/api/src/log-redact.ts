import type { FastifyRequest } from "fastify";

/**
 * Routes whose query string is someone's location (GET /trips/:id/nearby?lat=&lon=): the request log keeps the path
 * and drops the query, so where someone stood never reaches the logs.
 */
const PRIVATE_QUERY = [/^\/trips\/[^/?#]+\/nearby(?:[/?#]|$)/];

/** The URL as it may be logged. */
export function loggedUrl(url: string): string {
  return PRIVATE_QUERY.some((r) => r.test(url)) ? url.split("?")[0]!.split("#")[0]! : url;
}

/** Fastify's own request serializer (lib/logger-pino.js), with the URL passed through loggedUrl. */
export function requestSerializer(req: FastifyRequest) {
  return {
    method: req.method,
    url: loggedUrl(req.url),
    version: req.headers?.["accept-version"],
    host: req.host,
    remoteAddress: req.ip,
    remotePort: req.socket ? req.socket.remotePort : undefined,
  };
}

/** Logger options with the redacting request serializer, unless the caller brought its own. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- pino's serializer type
type Serializers = Record<string, (value: any) => unknown>;

export function withRedactedRequests<T extends object>(options: T): T & { serializers: Serializers } {
  const own = (options as { serializers?: Serializers }).serializers ?? {};
  return { ...options, serializers: { req: requestSerializer, ...own } };
}
