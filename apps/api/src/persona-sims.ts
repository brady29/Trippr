/**
 * Persona simulations on Vertex AI: Gemini invents groups of travelling friends and plays each member swiping real catalogue
 * cards; the swipes go through the replay evaluation (learned model against the rules and the catalogue's ranking), and the
 * model is fitted on all groups to give a candidate set of starting weights. See services/gcp/personas.ts for what this can
 * and cannot say.
 *
 *   pnpm persona-sims --bundle gs://BUCKET/bundles --embeddings gs://BUCKET/embeddings --out gs://BUCKET/persona-sims --max-usd 25
 *   pnpm persona-sims --bundle pipelines/tests/fixtures/expected/bundle --from-swipes swipes.json --out ./sims   # re-run the evaluation, no model calls
 *
 * Options: --groups 6, --members 5, --sessions 8, --cards-per-session 12, --cities 8 (the cities with the most places),
 * --cards-per-city 40 (each city's best-ranked), --seed N, --concurrency 4, --max-usd 25 (calls stop before it is crossed),
 * --date YYYY-MM-DD, --embeddings LOCATION (the place vectors; without it, fake hashing vectors: a plumbing run),
 * --from-swipes FILE (a swipes.json from an earlier run).
 * Env: GCP_PROJECT_ID, VERTEX_LOCATION (us-central1), GEMINI_MODEL (gemini-2.5-flash; check which models your project has),
 * GEMINI_USD_PER_M_INPUT (0.30) and GEMINI_USD_PER_M_OUTPUT (2.50) (check the current Vertex AI prices for the model),
 * GEMINI_THINKING_BUDGET (unset: the model's default), and GCP_ACCESS_TOKEN or a signed-in gcloud.
 * Writes swipes.json, report.json, report.md and prior.json to --out/<date>/.
 */
import { readFile } from "node:fs/promises";
import { openStore, selectBundle } from "./services/catalogue/bundle";
import { readEmbeddingsRun } from "./services/catalogue/embeddings";
import { openOutput } from "./services/gcp/output";
import { byGroup, geminiAsk, opinionsFromSwipes, runPersonaSims, type SimCard, type SimGroup, type SimSwipe } from "./services/gcp/personas";
import { required, Spend, tokenSource } from "./services/gcp/vertex";
import { unit } from "./services/recommend/core";
import { MODEL_TUNING, buildIndex, fitLogistic, namedWeights, priorWeights, trainingRows } from "./services/recommend/model";
import { renderReplay, replay, type ReplayPlace, type ReplayReport } from "./services/recommend/replay";
import { fakeVector } from "./services/search/embedder";
import { fakePlaceText } from "./services/search/fake-run";

const log = {
  info: (obj: unknown, msg?: string) => console.log(JSON.stringify({ level: 30, msg, ...(obj as object) })),
  warn: (obj: unknown, msg?: string) => console.warn(JSON.stringify({ level: 40, msg, ...(obj as object) })),
};
const args = process.argv.slice(2);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const num = (name: string, fallback: number) => (option(name) !== undefined ? Number(option(name)) : fallback);

const bundleLocation = option("--bundle");
const out = option("--out");
if (!bundleLocation || !out) throw new Error("usage: persona-sims --bundle LOCATION --out LOCATION [--embeddings LOCATION] [--max-usd 25]");
const date = option("--date") ?? new Date().toISOString().slice(0, 10);

const { bundle } = await selectBundle(await openStore(bundleLocation), option("--bundle-date"));
if (!bundle) throw new Error(`no usable bundle in ${bundleLocation}`);

// The place vectors the model reads; fake ones (a plumbing run) without --embeddings.
let vectorOf: (id: string) => Float32Array | null;
let vectorsFrom: string;
const embeddings = option("--embeddings");
if (embeddings) {
  const run = await readEmbeddingsRun(await openStore(embeddings), option("--embeddings-date") ?? bundle.date);
  const { dims } = run.manifest;
  const rows = new Map(run.placeIds.map((id, row) => [id, row]));
  vectorOf = (id) => (rows.has(id) ? unit(run.matrix.subarray(rows.get(id)! * dims, (rows.get(id)! + 1) * dims)) : null);
  vectorsFrom = `${run.manifest.model} (${dims} dimensions)`;
} else {
  const dims = 64;
  const byId = new Map(bundle.places.map((p) => [p.id, p]));
  vectorOf = (id) => (byId.has(id) ? fakeVector(fakePlaceText(byId.get(id)!), dims) : null);
  vectorsFrom = "FAKE hashing vectors (a plumbing run: the vectors say nothing about meaning)";
}

// The cards: the best-ranked places of the cities with the most places.
const perCity = new Map<string, typeof bundle.places>();
for (const p of bundle.places) perCity.set(p.city_code, [...(perCity.get(p.city_code) ?? []), p]);
const cities = [...perCity].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])).slice(0, num("--cities", 8));
const chosen = cities.flatMap(([, ps]) => [...ps].sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id)).slice(0, num("--cards-per-city", 40)));
const cards: SimCard[] = chosen.map((p) => {
  const e = bundle.enrichment.get(p.id);
  return {
    id: p.id,
    title: e?.display_name ?? p.name_en ?? p.name,
    city: p.city_code,
    category: p.category,
    rank: p.rank,
    summary: e?.summary ?? null,
    price: e?.price_level ?? null,
    durationMin: e?.duration_min ?? null,
    bestTime: e?.best_time ?? null,
  };
});
const places: ReplayPlace[] = chosen.map((p) => ({ id: p.id, city: p.city_code, category: p.category, tags: [p.tag], rank: p.rank, catalogue: true, planned: false, vector: vectorOf(p.id) }));

let groups: SimGroup[];
let swipes: SimSwipe[];
let spent = 0;
let calls = 0;
let stoppedByCap = false;
let model = "(from an earlier run)";
const fromSwipes = option("--from-swipes");
if (fromSwipes) {
  ({ groups, swipes } = JSON.parse(await readFile(fromSwipes, "utf8")) as { groups: SimGroup[]; swipes: SimSwipe[] });
} else {
  const spend = new Spend(num("--max-usd", 25));
  model = process.env.GEMINI_MODEL ?? "gemini-2.5-flash";
  const ask = geminiAsk({
    vertex: { project: required(process.env, "GCP_PROJECT_ID", "the Google Cloud project that pays for Vertex AI"), location: process.env.VERTEX_LOCATION ?? "us-central1" },
    model,
    token: tokenSource(),
    spend,
    prices: { input: Number(process.env.GEMINI_USD_PER_M_INPUT ?? 0.3), output: Number(process.env.GEMINI_USD_PER_M_OUTPUT ?? 2.5) },
    ...(process.env.GEMINI_THINKING_BUDGET ? { thinkingBudget: Number(process.env.GEMINI_THINKING_BUDGET) } : {}),
  });
  const result = await runPersonaSims({ ask, spend, log }, cards, {
    groups: num("--groups", 6),
    members: num("--members", 5),
    sessions: num("--sessions", 8),
    cardsPerSession: num("--cards-per-session", 12),
    seed: num("--seed", 20261130),
    concurrency: num("--concurrency", 4),
  });
  ({ groups, swipes, spent, calls, stoppedByCap } = result);
}

// The replay, one group (a trip) at a time, and the model fitted on every group for a candidate set of starting weights.
const perGroup: { group: string; style: string; report: ReplayReport }[] = [];
const rows: Float64Array[] = [];
const labels: number[] = [];
const weights: number[] = [];
const placeMap = new Map(places.map((p) => [p.id, p]));
for (const [groupId, list] of byGroup(swipes)) {
  const opinions = opinionsFromSwipes(list, MODEL_TUNING.mustWeight);
  if (opinions.length < 40) continue;
  perGroup.push({ group: groupId, style: groups.find((g) => g.id === groupId)?.style ?? "", report: replay(opinions, places, { warmup: 30, block: 25 }) });
  const training = trainingRows(buildIndex(opinions, placeMap, { usePlans: false }));
  rows.push(...training.rows);
  labels.push(...training.labels);
  weights.push(...training.weights);
}
const pooled = rows.length ? fitLogistic(rows, labels, weights, priorWeights(), MODEL_TUNING) : priorWeights();

const methods = perGroup[0]?.report.rows.map((r) => r.method) ?? [];
const meanAuc = (method: string) => {
  const xs = perGroup.map((g) => g.report.rows.find((r) => r.method === method)?.auc).filter((x): x is number => x != null);
  return xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 1000) / 1000 : null;
};
const decisions = { yes: 0, no: 0, must: 0, skip: 0 };
for (const s of swipes) decisions[s.decision]++;
const summary = {
  date,
  model,
  vectors: vectorsFrom,
  bundle: bundle.date,
  cards: cards.length,
  cities: cities.map(([c]) => c),
  groups: groups.length,
  personas: groups.reduce((n, g) => n + g.members.length, 0),
  swipes: swipes.length,
  decisions,
  usd: Math.round(spent * 100) / 100,
  calls,
  stoppedByCap,
  meanAucByMethod: Object.fromEntries(methods.map((m) => [m, meanAuc(m)])),
  pooledWeights: namedWeights({ weights: pooled }),
};

const md = [
  `# Persona simulations, ${date}`,
  "",
  `${summary.personas} personas in ${summary.groups} groups made by ${model} swiped ${summary.swipes} cards (${decisions.yes} yes, ${decisions.must} must do, ${decisions.no} no, ${decisions.skip} skip) from ${cards.length} places in ${cities.length} cities of the ${bundle.date} bundle. Place vectors: ${vectorsFrom}. Spent about $${summary.usd} in ${calls} calls${stoppedByCap ? " (stopped at the spend cap)" : ""}.`,
  "",
  "Language-model personas reading card text, not real people: a richer test than the geometric simulation, not a verdict on real groups.",
  "",
  "## Mean AUC over groups (each group replayed as its own trip)",
  "",
  "| method | mean AUC |",
  "|---|---|",
  ...methods.map((m) => `| ${m} | ${meanAuc(m)?.toFixed(3) ?? "n/a"} |`),
  "",
  "## Weights fitted on every group (a candidate set of starting weights)",
  "",
  Object.entries(summary.pooledWeights).map(([k, v]) => `${k} ${v}`).join(", "),
  "",
  "## Each group",
  "",
  ...perGroup.flatMap((g) => [renderReplay(g.report, `### ${g.group}: ${g.style}`)]),
].join("\n");

const store = await openOutput(out);
await store.write(date, "swipes.json", JSON.stringify({ groups, swipes }, null, 1));
await store.write(date, "report.json", JSON.stringify({ ...summary, perGroup }, null, 1));
await store.write(date, "report.md", md);
await store.write(date, "prior.json", JSON.stringify({ fittedOn: summary.swipes, groups: summary.groups, model, weights: summary.pooledWeights }, null, 1));
console.log(md);
log.info({ ...summary, written: `${store.location}${date}/` }, "persona simulations done");
