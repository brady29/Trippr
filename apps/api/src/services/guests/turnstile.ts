import type { Config } from "../../config";

/**
 * Cloudflare Turnstile: the web app runs the (mostly invisible) check and sends its token; the server asks Cloudflare
 * whether the token is good, once. Without TURNSTILE_SECRET nothing is checked (development and tests).
 */
export interface TurnstileResult {
  ok: boolean;
  /** Cloudflare's error codes, for the log. */
  errors: string[];
}

export async function verifyTurnstile(
  config: Pick<Config, "TURNSTILE_SECRET" | "TURNSTILE_VERIFY_URL">,
  token: string | undefined,
  ip: string,
  fetchImpl: typeof fetch = fetch,
): Promise<TurnstileResult> {
  if (!config.TURNSTILE_SECRET) return { ok: true, errors: [] };
  if (!token) return { ok: false, errors: ["missing-input-response"] };
  const form = new URLSearchParams({ secret: config.TURNSTILE_SECRET, response: token, remoteip: ip });
  try {
    const res = await fetchImpl(config.TURNSTILE_VERIFY_URL, { method: "POST", body: form, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return { ok: false, errors: [`http-${res.status}`] };
    const body = (await res.json()) as { success?: boolean; "error-codes"?: string[] };
    return { ok: body.success === true, errors: body["error-codes"] ?? [] };
  } catch (err) {
    return { ok: false, errors: [err instanceof Error ? err.message : "unreachable"] };
  }
}
