/**
 * Request rate limits, kept in this process (each API instance counts its
 * own requests). A token bucket per key: `perMinute` requests can arrive at
 * once, and the allowance refills evenly over a minute.
 */
export class RateLimiter {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Take one request from `key`'s allowance. Returns null when allowed, else the seconds until the next one is. */
  take(key: string, perMinute: number): number | null {
    const now = this.now();
    const rate = perMinute / 60_000;
    const bucket = this.buckets.get(key);
    const tokens = bucket ? Math.min(perMinute, bucket.tokens + (now - bucket.at) * rate) : perMinute;
    if (tokens < 1) {
      this.buckets.set(key, { tokens, at: now });
      return Math.max(1, Math.ceil((1 - tokens) / rate / 1000));
    }
    this.buckets.set(key, { tokens: tokens - 1, at: now });
    if (this.buckets.size > 20_000) this.sweep(now);
    return null;
  }

  /** Forget buckets that have refilled completely (they behave like new ones). */
  private sweep(now: number) {
    for (const [key, b] of this.buckets) if (now - b.at > 60_000) this.buckets.delete(key);
  }
}

export interface RateRule {
  name: string;
  perMinute: number;
  /** Fastify's route pattern (e.g. "/invites/:token") and the method. */
  matches(method: string, route: string): boolean;
  /** "ip" (default): per client address. "path": per URL (calendar feeds, fetched from shared addresses). */
  keyBy?: "ip" | "path";
}

/**
 * The stricter limits for endpoints anyone can call without signing in: the
 * sign-in shortcuts and invite tokens (guessing), calendar feeds (fetched by
 * calendar apps), booking link clicks (counted), shared trip pages and copies, and the webhooks. Everything else shares
 * the general limit.
 */
export function publicRules(strictPerMinute: number): RateRule[] {
  return [
    { name: "sign-in", perMinute: strictPerMinute, matches: (m, r) => m === "POST" && r.startsWith("/auth/") },
    { name: "invite", perMinute: strictPerMinute, matches: (_m, r) => r.startsWith("/invites/") },
    { name: "calendar", perMinute: strictPerMinute * 3, keyBy: "path", matches: (_m, r) => r === "/cal/:file" },
    { name: "go", perMinute: strictPerMinute * 3, matches: (m, r) => m === "GET" && r === "/go/:linkId" },
    // Shared trip pages are drawn on the web server, so every visitor comes from its few addresses: limited per page.
    { name: "share", perMinute: strictPerMinute * 6, keyBy: "path", matches: (m, r) => m === "GET" && (r === "/shares/:slug" || r === "/shares/popular") },
    { name: "share-copy", perMinute: strictPerMinute, matches: (m, r) => m === "POST" && r === "/shares/:slug/copy" },
    {
      name: "webhook",
      perMinute: strictPerMinute * 6,
      matches: (m, r) => m === "POST" && (r.startsWith("/inbound/") || r.startsWith("/telegram/") || r.startsWith("/instagram/") || r.startsWith("/webhooks/")),
    },
    // The demo booking provider's checkout page (BOOKING_PROVIDER=demo), which anyone with the link can open.
    { name: "booking-demo", perMinute: strictPerMinute * 3, matches: (_m, r) => r.startsWith("/booking-demo/") },
  ];
}
