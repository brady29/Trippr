import type { ZodTypeAny, z } from "zod";
import { badRequest } from "./errors";

/** Checks input against a schema; anything else is a 400 with the schema's own account of what is wrong. */
export function parse<S extends ZodTypeAny>(schema: S, data: unknown): z.output<S> {
  const result = schema.safeParse(data ?? {});
  if (!result.success) throw badRequest("Invalid request", result.error.flatten());
  return result.data;
}
