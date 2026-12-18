/**
 * The web app's origins, from WEB_ORIGIN: a comma-separated list of exact origins ("https://gadaboo.ca") and, for
 * Vercel's preview deployments, patterns with one "*" inside the host's first label
 * ("https://gadaboo-git-*-brady-e9fc.vercel.app"). A "*" stands for one or more of a-z, 0-9 and "-", so it never
 * reaches past a dot into another label.
 *
 * Patterns are kept narrow on purpose: https only, one "*", fixed text beside it in the same label, and at least two
 * whole labels after it. "https://*.vercel.app" or "https://gadaboo-*" are refused, since they would let anyone's
 * site in.
 *
 * Signing in is a bearer token the web app keeps in its own storage (no cookies, no credentialed CORS), so another
 * origin on this list can call the API but can't borrow anyone's sign-in.
 */
export interface WebOrigins {
  /** The exact origins only: for places that can't take a pattern, like a CSP frame-ancestors list. */
  exact: string[];
  /** Exact origins and patterns, as @fastify/cors takes them. */
  cors: (string | RegExp)[];
  /** Whether a request's Origin header is one of ours. */
  allows(origin: string | undefined): boolean;
}

const LABEL_CHARS = "[a-z0-9-]+";

/** Why a pattern is refused, or null when it is narrow enough to use. */
export function patternProblem(entry: string): string | null {
  const match = /^https:\/\/([^/:]+)$/.exec(entry);
  if (!match) return "must be https://host with no path or port";
  const host = match[1]!;
  if (host !== host.toLowerCase()) return "must be lower case";
  if (host.split("*").length !== 2) return "must have exactly one *";
  const labels = host.split(".");
  const starAt = labels.findIndex((l) => l.includes("*"));
  if (starAt !== 0) return "the * must be in the host's first label";
  if (labels[0] === "*") return "the * needs fixed text beside it in its label (e.g. app-*-team)";
  if (labels.length - 1 < 2) return "needs at least two whole labels after the * (e.g. .vercel.app)";
  if (!/^[a-z0-9*-]+$/.test(labels[0]!) || !labels.slice(1).every((l) => /^[a-z0-9-]+$/.test(l))) return "has characters a host can't have";
  return null;
}

function toRegExp(entry: string): RegExp {
  const escaped = entry.replace(/[.+?^${}()|[\]\\/]/g, "\\$&").replace("*", LABEL_CHARS);
  return new RegExp(`^${escaped}$`);
}

export function parseWebOrigins(value: string): WebOrigins {
  const entries = value
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  const exact = entries.filter((e) => !e.includes("*"));
  const patterns = entries.filter((e) => e.includes("*")).map(toRegExp);
  const exactSet = new Set(exact);
  return {
    exact,
    cors: [...exact, ...patterns],
    allows: (origin) => Boolean(origin) && (exactSet.has(origin!) || patterns.some((p) => p.test(origin!))),
  };
}

/** Every refused pattern in a WEB_ORIGIN value, as "entry: why". */
export function webOriginProblems(value: string): string[] {
  return value
    .split(",")
    .map((o) => o.trim())
    .filter((e) => e.includes("*"))
    .flatMap((e) => {
      const why = patternProblem(e);
      return why ? [`${e}: ${why}`] : [];
    });
}
