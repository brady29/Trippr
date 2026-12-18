import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  BUNDLE_FILES,
  BUNDLE_FORMAT,
  EMBEDDINGS_MANIFEST_FILE,
  STAY_BUNDLE_FILES,
  bundleCityCoverSchema,
  bundleEnrichmentSchema,
  bundleHotelSchema,
  bundleManifestSchema,
  bundlePlaceSchema,
  bundleSourceInfoSchema,
  bundleStayUnitSchema,
  embeddingsManifestSchema,
  wikivoyageSectionsFileSchema,
} from "../src";
import { fieldAt, fromJsonSchema, fromZod, type Shape } from "./contract-shape";

/**
 * The pipeline writes the bundle and the API reads it, each with its own schema library. This test is what makes them
 * one format: the pipeline exports its pydantic models as JSON Schema (pipelines/src/gadaboo_data/contract.py, kept
 * current by pipelines/tests/test_contract.py) and every zod schema the API reads a bundle with must describe the same
 * documents: the same fields, the same optionality, and the same enums, lengths, ranges and patterns.
 *
 * When it fails after a pipeline change, change the zod schema to match (and decide whether bundles already loaded
 * still parse). When it fails after a zod change, the pipeline's model has to change first.
 */
const CONTRACT = resolve(import.meta.dirname, "../../../pipelines/tests/fixtures/expected/contract.json");
const contract = JSON.parse(readFileSync(CONTRACT, "utf8")) as {
  format: number;
  files: Record<string, string>;
  schemas: Record<string, Record<string, unknown>>;
};

/** The pipeline's model, and the zod schema the API parses that file (or line) with. */
const SCHEMAS: Record<string, z.ZodTypeAny> = {
  BundleManifest: bundleManifestSchema,
  BundlePlace: bundlePlaceSchema,
  BundleSourceInfo: bundleSourceInfoSchema,
  BundleEnrichment: bundleEnrichmentSchema,
  BundleCityCover: bundleCityCoverSchema,
  BundleStayUnit: bundleStayUnitSchema,
  BundleHotel: bundleHotelSchema,
  EmbeddingsManifest: embeddingsManifestSchema,
  /** Not a bundle file: seed/wikivoyage-sections.json (pipelines/src/gadaboo_data/extract/wikivoyage_sections.py). */
  WikivoyageSectionsFile: wikivoyageSectionsFileSchema,
};

/**
 * Where the reader accepts more than the pipeline writes, on purpose. Each entry is checked: it must still be true of
 * the zod schema, and it is then set aside before the two sides are compared. Nothing else may differ.
 */
const READER_ALSO_ACCEPTS: { schema: string; path: string[]; also: "absent" | "null"; because: string }[] = [
  { schema: "BundleManifest", path: ["enrichment"], also: "null", because: 'bundles written before the pipeline left absent sections out carry "enrichment": null' },
  { schema: "BundleManifest", path: ["files", "[]", "rows"], also: "absent", because: "the first bundles listed files without row counts" },
  { schema: "BundleManifest", path: ["evals"], also: "absent", because: "the first bundles had no evals; the reader defaults to {}" },
  { schema: "BundleManifest", path: ["checks", "results", "[]", "data"], also: "absent", because: "a check result without data reads as {}" },
];

function readerShape(name: string): Shape {
  const shape = fromZod(SCHEMAS[name]!, name);
  for (const tolerance of READER_ALSO_ACCEPTS.filter((t) => t.schema === name)) {
    const field = fieldAt(shape, tolerance.path);
    const where = `${name}.${tolerance.path.join(".")}`;
    if (tolerance.also === "absent") {
      if (field.required) throw new Error(`${where} is required now: drop it from READER_ALSO_ACCEPTS`);
      field.required = true;
    } else {
      if (!field.shape.nullable) throw new Error(`${where} no longer accepts null: drop it from READER_ALSO_ACCEPTS`);
      delete field.shape.nullable;
    }
  }
  return shape;
}

describe("the pipeline's models and the API's zod schemas are one format", () => {
  it("covers every model the pipeline exports", () => {
    expect(Object.keys(SCHEMAS).sort()).toEqual(Object.keys(contract.schemas).sort());
  });

  it.each(Object.keys(SCHEMAS))("%s: same fields, optionality and constraints", (name) => {
    expect(readerShape(name)).toEqual(fromJsonSchema(contract.schemas[name]!));
  });

  it("uses the same format number and file names", () => {
    expect(contract.format).toBe(BUNDLE_FORMAT);
    expect(contract.files).toEqual({
      PLACES_FILE: BUNDLE_FILES.places,
      PARQUET_FILE: BUNDLE_FILES.parquet,
      SOURCES_FILE: BUNDLE_FILES.sources,
      MANIFEST_FILE: BUNDLE_FILES.manifest,
      CITY_COVERS_FILE: BUNDLE_FILES.cityCovers,
      ENRICHMENT_FILE: BUNDLE_FILES.enrichment,
      ENRICHMENT_PARQUET_FILE: BUNDLE_FILES.enrichmentParquet,
      STAY_UNIT_FILE: STAY_BUNDLE_FILES.units,
      HOTELS_FILE: STAY_BUNDLE_FILES.hotels,
      STAY_UNIT_PARQUET: STAY_BUNDLE_FILES.unitsParquet,
      HOTELS_PARQUET: STAY_BUNDLE_FILES.hotelsParquet,
      EMBEDDINGS_MANIFEST_FILE,
    });
    // Every name the reader knows is one the pipeline exported, and the other way round.
    expect(new Set(Object.values(contract.files))).toEqual(new Set([...Object.values(BUNDLE_FILES), ...Object.values(STAY_BUNDLE_FILES), EMBEDDINGS_MANIFEST_FILE]));
  });
});

describe("the comparison itself", () => {
  const strict = { type: "object", additionalProperties: false, required: ["id"], properties: { id: { type: "string", pattern: "^a$" }, n: { anyOf: [{ type: "integer", minimum: 1, maximum: 5 }, { type: "null" }] } } };

  it("sees a missing field, a changed bound, a changed pattern and changed optionality", async () => {
    const { z } = await import("zod");
    const same = z.object({ id: z.string().regex(/^a$/), n: z.number().int().min(1).max(5).nullable().optional() }).strict();
    expect(fromZod(same)).toEqual(fromJsonSchema(strict));
    for (const other of [
      z.object({ id: z.string().regex(/^a$/) }).strict(),
      z.object({ id: z.string().regex(/^a$/), n: z.number().int().min(1).max(6).nullable().optional() }).strict(),
      z.object({ id: z.string().regex(/^b$/), n: z.number().int().min(1).max(5).nullable().optional() }).strict(),
      z.object({ id: z.string().regex(/^a$/), n: z.number().int().min(1).max(5).nullable() }).strict(),
      z.object({ id: z.string().regex(/^a$/), n: z.number().int().min(1).max(5).optional() }).strict(),
      z.object({ id: z.string().regex(/^a$/), n: z.number().min(1).max(5).nullable().optional() }).strict(),
      z.object({ id: z.string().regex(/^a$/), n: z.number().int().min(1).max(5).nullable().optional() }),
    ]) {
      expect(fromZod(other)).not.toEqual(fromJsonSchema(strict));
    }
  });

  it("sees a changed URL check and a changed discriminated union", async () => {
    const { z } = await import("zod");
    const option = (kind: string, extra: Record<string, unknown> = {}) => ({
      type: "object",
      required: ["kind", "text"],
      properties: { kind: { const: kind, type: "string" }, text: { type: "string" }, ...extra },
    });
    const schema = {
      type: "object",
      required: ["url", "blocks"],
      properties: {
        url: { type: "string", format: "uri" },
        blocks: {
          type: "array",
          items: {
            oneOf: [{ $ref: "#/$defs/A" }, { $ref: "#/$defs/B" }],
            discriminator: { propertyName: "kind", mapping: { a: "#/$defs/A", b: "#/$defs/B" } },
          },
        },
      },
      $defs: { A: option("a"), B: option("b", { n: { type: "integer" } }) },
    };
    const a = z.object({ kind: z.literal("a"), text: z.string() });
    const b = z.object({ kind: z.literal("b"), text: z.string(), n: z.number().int().optional() });
    const same = z.object({ url: z.string().url(), blocks: z.array(z.discriminatedUnion("kind", [a, b])) });
    expect(fromZod(same)).toEqual(fromJsonSchema(schema));
    for (const other of [
      z.object({ url: z.string(), blocks: z.array(z.discriminatedUnion("kind", [a, b])) }),
      z.object({ url: z.string().url(), blocks: z.array(z.discriminatedUnion("kind", [a])) }),
      z.object({ url: z.string().url(), blocks: z.array(z.discriminatedUnion("kind", [a, b.extend({ n: z.number().int() })])) }),
      z.object({ url: z.string().url(), blocks: z.array(z.discriminatedUnion("kind", [a, b.extend({ kind: z.literal("c") })])) }),
    ]) {
      expect(fromZod(other)).not.toEqual(fromJsonSchema(schema));
    }
    // A mapping that sends a value to the wrong option is refused.
    const crossed = structuredClone(schema);
    crossed.properties.blocks.items.discriminator.mapping = { a: "#/$defs/B", b: "#/$defs/A" };
    expect(() => fromJsonSchema(crossed)).toThrow(/does not match/);
  });

  it("refuses to compare what it does not understand", async () => {
    const { z } = await import("zod");
    expect(() => fromZod(z.object({ at: z.string().datetime() }))).toThrow(/not compared/);
    expect(() => fromZod(z.object({ n: z.number().positive() }))).toThrow(/not compared/);
    expect(() => fromJsonSchema({ type: "string", format: "date-time" })).toThrow(/not compared/);
    expect(() => fromJsonSchema({ oneOf: [{ type: "string" }, { type: "integer" }] })).toThrow(/only discriminated/);
    expect(() => fromZod(z.union([z.string(), z.number()]))).toThrow(/not compared/);
    expect(() => fromJsonSchema({ type: "integer", exclusiveMinimum: 0 })).toThrow(/not compared/);
  });
});
