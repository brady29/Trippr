import { execFile } from "node:child_process";
import { promisify } from "node:util";

/**
 * A small client for Vertex AI's REST API, for the offline jobs (photo embeddings, persona simulations). No SDK: an access
 * token, fetch, retries with backoff on 429 and 5xx, and a spend cap that stops a job before it goes over.
 *
 * Auth, first that applies: GCP_ACCESS_TOKEN (a fixed token, e.g. from google-github-actions/auth); on Cloud Run (a job sets
 * CLOUD_RUN_JOB) the metadata server's token for the job's service account; otherwise the output of GCP_ACCESS_TOKEN_COMMAND
 * (default `gcloud auth print-access-token`). Fetched tokens are reused for 40 minutes, since a token lasts an hour.
 */

const run = promisify(execFile);

export interface VertexConfig {
  project: string;
  /** e.g. us-central1, or "global" for models served from the global endpoint. */
  location: string;
}

export type TokenSource = () => Promise<string>;

export function tokenSource(env: NodeJS.ProcessEnv = process.env, now: () => number = Date.now, fetchImpl: typeof fetch = fetch): TokenSource {
  const fixed = env.GCP_ACCESS_TOKEN?.trim();
  if (fixed) return async () => fixed;
  const onCloudRun = Boolean(env.CLOUD_RUN_JOB || env.K_SERVICE);
  const command = (env.GCP_ACCESS_TOKEN_COMMAND ?? "gcloud auth print-access-token").trim().split(/\s+/);
  let cached: { token: string; at: number } | null = null;
  const fetchToken = async (): Promise<string> => {
    if (onCloudRun) {
      const res = await fetchImpl("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token", { headers: { "Metadata-Flavor": "Google" } });
      if (!res.ok) throw new Error(`the metadata server answered ${res.status}`);
      return ((await res.json()) as { access_token?: string }).access_token ?? "";
    }
    const { stdout } = await run(command[0]!, command.slice(1), { timeout: 30_000 });
    return stdout.trim();
  };
  return async () => {
    if (cached && now() - cached.at < 40 * 60_000) return cached.token;
    const token = await fetchToken();
    if (!token) throw new Error(onCloudRun ? "the metadata server gave no token" : `${command.join(" ")} printed no token`);
    cached = { token, at: now() };
    return token;
  };
}

/** The URL of a Google publisher model's method on Vertex AI. */
export function modelUrl(config: VertexConfig, model: string, method: "predict" | "generateContent"): string {
  const host = config.location === "global" ? "aiplatform.googleapis.com" : `${config.location}-aiplatform.googleapis.com`;
  return `https://${host}/v1/projects/${config.project}/locations/${config.location}/publishers/google/models/${model}:${method}`;
}

export class SpendCapReached extends Error {
  constructor(
    readonly spent: number,
    readonly cap: number,
  ) {
    super(`spend cap reached: about $${spent.toFixed(2)} of $${cap.toFixed(2)}`);
  }
}

/**
 * What a job has spent, estimated from the list prices it is given (Vertex AI bills by tokens and images; the estimate is
 * only as good as the prices passed in). `reserve` before a call refuses one that would cross the cap.
 */
export class Spend {
  spent = 0;
  calls = 0;
  constructor(readonly cap: number) {}
  reserve(estimate: number) {
    if (this.spent + estimate > this.cap) throw new SpendCapReached(this.spent, this.cap);
  }
  add(usd: number) {
    this.spent += usd;
    this.calls++;
  }
}

export interface PostOptions {
  token: TokenSource;
  fetchImpl?: typeof fetch;
  retries?: number;
  /** Milliseconds before the first retry; doubles each time. */
  backoffMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** POST JSON to Vertex AI, retrying rate limits and server errors. Throws with the API's message otherwise. */
export async function postJson<T>(url: string, body: unknown, options: PostOptions): Promise<T> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const retries = options.retries ?? 5;
  const sleep = options.sleep ?? wait;
  let delay = options.backoffMs ?? 2000;
  for (let attempt = 0; ; attempt++) {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { authorization: `Bearer ${await options.token()}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) return (await res.json()) as T;
    const text = await res.text().catch(() => "");
    if ((res.status === 429 || res.status >= 500) && attempt < retries) {
      await sleep(delay + Math.floor(Math.random() * 250));
      delay *= 2;
      continue;
    }
    throw new Error(`Vertex AI answered ${res.status}: ${text.slice(0, 500)}`);
  }
}

/** Runs `work` over `items` with at most `concurrency` at a time; stops taking new items once `stop()` is true. */
export async function pool<T>(items: readonly T[], concurrency: number, work: (item: T, index: number) => Promise<void>, stop: () => boolean = () => false) {
  let next = 0;
  const worker = async () => {
    while (next < items.length && !stop()) {
      const i = next++;
      await work(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, worker));
}

/** A required environment variable, with a message that says what it is for. */
export function required(env: NodeJS.ProcessEnv, name: string, what: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} is not set (${what})`);
  return value;
}
