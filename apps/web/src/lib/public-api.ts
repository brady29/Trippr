import "server-only";
import { API_URL } from "./api";

/** How long public reads stay in the data cache, in seconds (DATA_PAGE_REVALIDATE; 0 reads every time, as e2e does). */
const REVALIDATE = Number(process.env.DATA_PAGE_REVALIDATE ?? 300);

/**
 * A public API read from a Server Component (no sign-in, no cookies), kept in Next's data cache for a few minutes.
 * Null when the API can't be reached or answers with an error: the page says so instead of failing.
 */
export async function fetchPublic<T>(path: string): Promise<T | null> {
  try {
    const res = await fetch(`${API_URL}${path}`, REVALIDATE > 0 ? { next: { revalidate: REVALIDATE } } : { cache: "no-store" });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}
