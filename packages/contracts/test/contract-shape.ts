import { z } from "zod";

/**
 * One plain description of a JSON value's shape, built two ways: from a zod schema and from JSON Schema (as pydantic
 * writes it). Two shapes that are deeply equal accept the same documents, as far as the keywords below go. Anything
 * either side uses that is not understood here throws, so a constraint is never skipped in silence.
 */
export type Shape = { nullable?: true } & (
  | { kind: "string"; min?: number; max?: number; pattern?: string }
  | { kind: "number"; int: boolean; min?: number; max?: number }
  | { kind: "boolean" }
  | { kind: "any" }
  | { kind: "enum"; values: (string | number | boolean)[] }
  | { kind: "array"; items: Shape; min?: number; max?: number }
  | { kind: "record"; values: Shape }
  | { kind: "object"; unknownKeys: "strict" | "strip" | "passthrough"; fields: Record<string, Field> }
);
export interface Field {
  required: boolean;
  shape: Shape;
}

const sorted = (values: (string | number | boolean)[]) => [...values].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
const defined = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

// --- from zod -----------------------------------------------------------------------------------------

/** String checks that change the value before it is tested, not what is accepted on the wire once it is well formed. */
const STRING_TRANSFORMS = new Set(["trim", "toUpperCase", "toLowerCase"]);

function zodField(schema: z.ZodTypeAny, at: string): Field {
  const name = schema._def.typeName as string;
  // A default fills in a missing key, so the key may be absent.
  if (name === "ZodOptional" || name === "ZodDefault") return { required: false, shape: zodField(schema._def.innerType, at).shape };
  return { required: true, shape: fromZod(schema, at) };
}

export function fromZod(schema: z.ZodTypeAny, at = "$"): Shape {
  const def = schema._def;
  switch (def.typeName as string) {
    case "ZodNullable":
      return { ...fromZod(def.innerType, at), nullable: true };
    case "ZodString": {
      const out: Shape = { kind: "string" };
      for (const check of def.checks as { kind: string; value?: number; regex?: RegExp }[]) {
        if (check.kind === "min") out.min = check.value;
        else if (check.kind === "max") out.max = check.value;
        else if (check.kind === "regex") {
          if (out.pattern !== undefined || check.regex!.flags) throw new Error(`${at}: one flagless regex per string, please`);
          out.pattern = check.regex!.source;
        } else if (!STRING_TRANSFORMS.has(check.kind)) throw new Error(`${at}: string check "${check.kind}" is not compared`);
      }
      return out;
    }
    case "ZodNumber": {
      const out: Shape = { kind: "number", int: false };
      for (const check of def.checks as { kind: string; value?: number; inclusive?: boolean }[]) {
        if (check.kind === "int") out.int = true;
        else if (check.kind === "min" && check.inclusive) out.min = check.value;
        else if (check.kind === "max" && check.inclusive) out.max = check.value;
        else throw new Error(`${at}: number check "${check.kind}" is not compared`);
      }
      return out;
    }
    case "ZodBoolean":
      return { kind: "boolean" };
    case "ZodUnknown":
    case "ZodAny":
      return { kind: "any" };
    case "ZodLiteral":
      return { kind: "enum", values: [def.value] };
    case "ZodEnum":
      return { kind: "enum", values: sorted(def.values) };
    case "ZodArray": {
      if (def.exactLength) throw new Error(`${at}: exact array lengths are not compared`);
      return defined({ kind: "array", items: fromZod(def.type, `${at}[]`), min: def.minLength?.value, max: def.maxLength?.value });
    }
    case "ZodRecord":
      if (def.keyType._def.typeName !== "ZodString" || def.keyType._def.checks.length) throw new Error(`${at}: record keys must be plain strings`);
      return { kind: "record", values: fromZod(def.valueType, `${at}{}`) };
    case "ZodObject": {
      const catchall = def.catchall._def.typeName as string;
      if (catchall !== "ZodNever") throw new Error(`${at}: catchall is not compared`);
      const fields: Record<string, Field> = {};
      for (const [key, value] of Object.entries(def.shape() as Record<string, z.ZodTypeAny>)) fields[key] = zodField(value, `${at}.${key}`);
      return { kind: "object", unknownKeys: def.unknownKeys, fields };
    }
    default:
      throw new Error(`${at}: ${def.typeName} is not compared`);
  }
}

// --- from JSON Schema ---------------------------------------------------------------------------------

type Json = Record<string, unknown>;

const KEYWORDS: Record<string, string[]> = {
  string: ["type", "minLength", "maxLength", "pattern", "enum", "const"],
  integer: ["type", "minimum", "maximum", "enum", "const"],
  number: ["type", "minimum", "maximum", "enum", "const"],
  boolean: ["type", "enum", "const"],
  array: ["type", "items", "minItems", "maxItems"],
  object: ["type", "properties", "required", "additionalProperties", "$defs"],
};

export function fromJsonSchema(node: Json, root: Json = node, at = "$"): Shape {
  if (typeof node.$ref === "string") {
    const name = node.$ref.replace("#/$defs/", "");
    const target = (root.$defs as Record<string, Json> | undefined)?.[name];
    if (!target || Object.keys(node).length !== 1) throw new Error(`${at}: cannot follow ${node.$ref}`);
    return fromJsonSchema(target, root, at);
  }
  if (Array.isArray(node.anyOf)) {
    const options = (node.anyOf as Json[]).filter((o) => o.type !== "null");
    if (options.length !== 1 || options.length === node.anyOf.length || Object.keys(node).length !== 1) throw new Error(`${at}: only "X or null" unions are compared`);
    return { ...fromJsonSchema(options[0]!, root, at), nullable: true };
  }
  const type = node.type as string;
  const known = KEYWORDS[type];
  if (!known) throw new Error(`${at}: type ${JSON.stringify(node.type)} is not compared`);
  const unknown = Object.keys(node).filter((k) => !known.includes(k));
  if (unknown.length) throw new Error(`${at}: JSON Schema keywords ${unknown.join(", ")} are not compared`);

  if ("const" in node) return { kind: "enum", values: [node.const as string] };
  if (Array.isArray(node.enum)) return { kind: "enum", values: sorted(node.enum as string[]) };
  switch (type) {
    case "string":
      return defined({ kind: "string", min: node.minLength as number | undefined, max: node.maxLength as number | undefined, pattern: node.pattern as string | undefined });
    case "integer":
    case "number":
      return defined({ kind: "number", int: type === "integer", min: node.minimum as number | undefined, max: node.maximum as number | undefined });
    case "boolean":
      return { kind: "boolean" };
    case "array":
      return defined({ kind: "array", items: fromJsonSchema(node.items as Json, root, `${at}[]`), min: node.minItems as number | undefined, max: node.maxItems as number | undefined });
    default: {
      const extra = node.additionalProperties;
      if (!node.properties) {
        // dict[str, X]
        if (extra === true) return { kind: "record", values: { kind: "any" } };
        if (extra && typeof extra === "object") return { kind: "record", values: fromJsonSchema(extra as Json, root, `${at}{}`) };
        throw new Error(`${at}: an object with no properties and no value type`);
      }
      const required = new Set((node.required as string[] | undefined) ?? []);
      const fields: Record<string, Field> = {};
      for (const [key, value] of Object.entries(node.properties as Record<string, Json>)) {
        fields[key] = { required: required.has(key), shape: fromJsonSchema(value, root, `${at}.${key}`) };
      }
      if (extra !== undefined && typeof extra !== "boolean") throw new Error(`${at}: typed extra properties are not compared`);
      return { kind: "object", unknownKeys: extra === false ? "strict" : extra === true ? "passthrough" : "strip", fields };
    }
  }
}

// --- finding a field ------------------------------------------------------------------------------------

/** The field at `path` inside `shape`: names step into objects, "[]" into an array's items. */
export function fieldAt(shape: Shape, path: string[]): Field {
  let field: Field | undefined;
  let here = shape;
  for (const step of path) {
    if (step === "[]") {
      if (here.kind !== "array") throw new Error(`${path.join(".")}: "${step}" is not an array`);
      here = here.items;
      continue;
    }
    if (here.kind !== "object" || !here.fields[step]) throw new Error(`${path.join(".")}: no field "${step}"`);
    field = here.fields[step];
    here = field.shape;
  }
  if (!field) throw new Error("a path names a field");
  return field;
}
