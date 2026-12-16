import { readFileSync } from "node:fs";
import { wikivoyageSectionsFileSchema, type WikivoyageCity } from "@gadaboo/contracts";

type Log = { warn(obj: unknown, msg?: string): void; info?(obj: unknown, msg?: string): void };

export interface WikivoyageSections {
  /** The city's See, Eat and Get around sections as Wikivoyage wrote them; null when the file has none for it. */
  forCity(code: string): WikivoyageCity | null;
  /** How many cities the file covers. */
  readonly cities: number;
}

/**
 * Wikivoyage in its own words (spec feature 10, part 1): the pipeline's `wikivoyage-sections` file, read once at
 * startup. The text is CC BY-SA 4.0 and is passed on unchanged with its link and licence, so share-alike applies to
 * it alone. A missing file just means no city shows any; a broken one is logged and treated the same way.
 */
export function loadWikivoyageSections(path: string, log: Log): WikivoyageSections {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return { forCity: () => null, cities: 0 };
  }
  let parsed;
  try {
    parsed = wikivoyageSectionsFileSchema.safeParse(JSON.parse(raw));
  } catch (err) {
    log.warn({ err, path }, "wikivoyage sections: the file isn't JSON; showing none");
    return { forCity: () => null, cities: 0 };
  }
  if (!parsed.success) {
    log.warn({ path, issues: parsed.error.issues.slice(0, 5) }, "wikivoyage sections: the file doesn't match its schema; showing none");
    return { forCity: () => null, cities: 0 };
  }
  const file = parsed.data;
  const byCode = new Map<string, WikivoyageCity>();
  for (const [code, city] of Object.entries(file.cities)) {
    const sections = city.sections.filter((s) => s.blocks.length > 0);
    if (!sections.length) continue;
    byCode.set(code.toUpperCase(), {
      cityCode: code.toUpperCase(),
      article: city.article,
      url: city.url,
      licence: file.licence,
      licenceUrl: file.licence_url,
      revision: city.revision,
      sections,
    });
  }
  return { forCity: (code) => byCode.get(code.toUpperCase()) ?? null, cities: byCode.size };
}
