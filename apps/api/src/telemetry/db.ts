import { SpanKind } from "@opentelemetry/api";
import type { AdminGraphClient, Params, QueryOptions } from "../db/graph";
import { inSpan } from "./trace";

/** The Cypher clause a query starts with (MATCH, MERGE, CREATE...), for the span's name. */
export function operationOf(cypher: string): string {
  for (const line of cypher.split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("//")) continue;
    return /^[A-Za-z]+/.exec(t)?.[0]?.toUpperCase() ?? "QUERY";
  }
  return "QUERY";
}

/**
 * The same client, with a client span around every query: the database, the operation, and the Cypher text (from
 * the repositories' .cypher files; parameters are never recorded). Rows returned go on the span.
 */
export function traceQueries<C extends AdminGraphClient>(db: C): C {
  const system = db.dialect === "neo4j" ? "neo4j" : "falkordb";
  const query = <T>(cypher: string, params?: Params, options?: QueryOptions): Promise<T[]> => {
    const operation = operationOf(cypher);
    return inSpan(
      `${operation} ${system}`,
      { kind: SpanKind.CLIENT, attributes: { "db.system.name": system, "db.operation.name": operation, "db.query.text": cypher.slice(0, 2000) } },
      async (span) => {
        const rows = await db.query<T>(cypher, params, options);
        span.setAttribute("db.response.returned_rows", rows.length);
        return rows;
      },
    );
  };
  return new Proxy(db, {
    get(target, prop) {
      if (prop === "query") return query;
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}
