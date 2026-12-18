import type { FastifyRequest } from "fastify";

/**
 * A request body handed to a trip operation as it came in. Nothing is checked here on purpose: the operation
 * parses it against its schema, so the same check runs whoever the caller is. The type only says which
 * operation the body is meant for.
 */
export const unchecked = <T>(req: FastifyRequest): T => (req.body ?? {}) as T;

/** The same for a query string: its values are still text, and the operation's schema reads them. */
export const uncheckedQuery = <T>(req: FastifyRequest): T => (req.query ?? {}) as T;
