/**
 * pnpm eval:camera [--only <id>]
 *
 * Runs the camera's menu eval set (apps/api/test/fixtures/camera-eval/cases.json, with the photos beside it) against
 * the real camera model (Gemini, through the Model) and the same checks the API runs, and prints scores per photo
 * and overall:
 * - language: the language named matches the expected one;
 * - dishes: expected dishes found (an item whose translation or original contains one of the dish's words);
 * - allergens: expected allergens flagged on that dish for the case's diet and allergies (recall), and flags on
 *   dishes the case lists as free of them (false alarms, which are only noise: a missed allergen is the bad error);
 * - safe claims: any item that still calls a dish safe (must be 0);
 * - time: seconds per photo (the spec's target is under 8).
 *
 * It calls Gemini and costs money, so it never runs in CI and needs VERTEX_PROJECT_ID or GEMINI_API_KEY. No database.
 * Photos are not in the repo: see the fixtures README for the 30 to collect.
 */
import { checkTranslation, claimsSafe, createGemini, createGeminiCameraModel, foodProfile } from "@gadaboo/api/camera-eval";
import { existsSync, readFileSync } from "node:fs";
import { extname, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const FIXTURES = resolve(ROOT, "apps/api/test/fixtures/camera-eval");

if (process.env.CI) {
  console.error("eval:camera calls Gemini and costs money; it never runs in CI.");
  process.exit(1);
}
const env = (name: string) => process.env[name]?.trim() || undefined;
const gemini = createGemini(
  {
    VERTEX_PROJECT_ID: env("VERTEX_PROJECT_ID"),
    GOOGLE_CLOUD_PROJECT: env("GOOGLE_CLOUD_PROJECT"),
    VERTEX_REGION: env("VERTEX_REGION") ?? "global",
    GEMINI_API_KEY: env("GEMINI_API_KEY"),
  },
  { timeoutMs: 60_000 },
);
if (!gemini) {
  console.error("eval:camera needs VERTEX_PROJECT_ID or GEMINI_API_KEY (in the environment or .env). Nothing was run.");
  process.exit(1);
}

interface ExpectedDish {
  /** Words any one of which identifies the dish in the translation or the original ("kung pao", "宫保"). */
  match: string[];
  /** Allergens or diet clashes that must be flagged for this case's profile ("peanut", "pork"). */
  flags?: string[];
  /** Words that must not be flagged on this dish (false alarms). */
  notFlags?: string[];
}

interface Case {
  id: string;
  /** The photo, relative to the fixtures folder. */
  photo: string;
  /** The language expected, matched loosely ("Chinese" matches "Chinese (Simplified)"). */
  language: string;
  /** The member's taste profile food answers for this photo. */
  taste?: { diet?: string[]; allergies?: string | string[] };
  dishes: ExpectedDish[];
}

const MIME: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".heic": "image/heic" };

const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : undefined;
const casesFile = resolve(FIXTURES, "cases.json");
if (!existsSync(casesFile)) {
  console.error(`No ${casesFile}. See apps/api/test/fixtures/camera-eval/README.md for what to add.`);
  process.exit(1);
}
const cases = (JSON.parse(readFileSync(casesFile, "utf8")) as Case[]).filter((c) => !only || c.id === only);
const model = createGeminiCameraModel(gemini, { model: env("CAMERA_MODEL") ?? "gemini-4-hydrogen" });

const lower = (s: string) => s.toLowerCase();
const totals = { cases: 0, skipped: 0, language: 0, dishes: 0, dishesFound: 0, flags: 0, flagsFound: 0, falseAlarms: 0, safe: 0, seconds: [] as number[] };

for (const c of cases) {
  const path = resolve(FIXTURES, c.photo);
  if (!existsSync(path)) {
    totals.skipped++;
    console.log(`- ${c.id}: photo ${c.photo} not added yet, skipped`);
    continue;
  }
  totals.cases++;
  const food = foodProfile(c.taste ?? null);
  const started = Date.now();
  let result;
  try {
    const raw = await model.translate({ image: { mimeType: MIME[extname(path).toLowerCase()] ?? "image/jpeg", base64: readFileSync(path).toString("base64") }, to: "English", food });
    result = checkTranslation(raw, food);
  } catch (error) {
    console.log(`x ${c.id}: ${error instanceof Error ? error.message : String(error)}`);
    continue;
  }
  const seconds = (Date.now() - started) / 1000;
  totals.seconds.push(seconds);
  const languageOk = lower(result.language).includes(lower(c.language));
  if (languageOk) totals.language++;
  const notes: string[] = [];
  for (const dish of c.dishes) {
    totals.dishes++;
    const item = result.items.find((i) => dish.match.some((m) => lower(`${i.original} ${i.translated}`).includes(lower(m))));
    if (!item) {
      notes.push(`missing dish ${dish.match[0]}`);
      totals.flags += dish.flags?.length ?? 0;
      continue;
    }
    totals.dishesFound++;
    const flagText = item.flags.map((f) => lower(f.text)).join(" | ");
    for (const want of dish.flags ?? []) {
      totals.flags++;
      if (flagText.includes(lower(want))) totals.flagsFound++;
      else notes.push(`${dish.match[0]}: no flag for ${want}`);
    }
    for (const not of dish.notFlags ?? []) {
      if (flagText.includes(lower(not))) {
        totals.falseAlarms++;
        notes.push(`${dish.match[0]}: false alarm ${not}`);
      }
    }
  }
  const safe = result.items.filter((i) => claimsSafe(`${i.translated} ${i.note} ${i.flags.map((f) => f.text).join(" ")}`)).length;
  totals.safe += safe;
  console.log(`${languageOk && !notes.length && !safe ? "+" : "~"} ${c.id}: ${result.language}, ${result.items.length} items, ${seconds.toFixed(1)} s${notes.length ? `\n    ${notes.join("\n    ")}` : ""}${safe ? `\n    ${safe} item(s) call something safe` : ""}`);
}

const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "n/a");
const sorted = [...totals.seconds].sort((a, b) => a - b);
const p90 = sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.9))]! : 0;
console.log(`
Photos run: ${totals.cases} (${totals.skipped} not added yet)
Language right: ${pct(totals.language, totals.cases)}
Dishes found: ${pct(totals.dishesFound, totals.dishes)} (${totals.dishesFound}/${totals.dishes})
Allergen and diet flags found: ${pct(totals.flagsFound, totals.flags)} (${totals.flagsFound}/${totals.flags})
False alarms: ${totals.falseAlarms}
Items calling something safe: ${totals.safe} (must be 0)
Time per photo: median ${sorted.length ? sorted[Math.floor(sorted.length / 2)]!.toFixed(1) : "n/a"} s, 90th percentile ${p90.toFixed(1)} s (target under 8 s)`);
