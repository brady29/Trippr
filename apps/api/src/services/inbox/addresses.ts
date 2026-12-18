/**
 * Reading the envelope of an inbound email: whose address it was sent to, and whether the sender is who the From line
 * says. Pure functions over what the inbound email service hands us, so they are tested on their own.
 */

type Header = { Name: string; Value: string };

/** A person's own address: username@domain, or username+tag@domain to name one of their trips. */
export interface PersonalRecipient {
  username: string;
  /** What came after the "+", lower case; null when there was none. */
  tag: string | null;
}

const domainOf = (email: string | null | undefined) => {
  const at = email?.lastIndexOf("@") ?? -1;
  return at > 0 ? email!.slice(at + 1).trim().toLowerCase().replace(/>$/, "") : null;
};

/**
 * Every one of `recipients` on `domain`, read as a name (a trip's handle or a username) and tag, in order, each name
 * once (the first tag it came with).
 */
export function recipientsOn(recipients: (string | null | undefined)[], domain: string | undefined): PersonalRecipient[] {
  if (!domain) return [];
  const found = new Map<string, PersonalRecipient>();
  for (const raw of recipients) {
    const email = raw?.trim().replace(/^.*</, "").replace(/>.*$/, "").toLowerCase();
    if (!email || domainOf(email) !== domain) continue;
    const local = email.slice(0, email.lastIndexOf("@"));
    const plus = local.indexOf("+");
    const username = plus < 0 ? local : local.slice(0, plus);
    const tag = plus < 0 ? null : local.slice(plus + 1) || null;
    if (username && !found.has(username)) found.set(username, { username, tag });
  }
  return [...found.values()];
}

/** The first of `recipients` on `domain`, read as a username and tag; null when none is. */
export function personalRecipient(recipients: (string | null | undefined)[], domain: string | undefined): PersonalRecipient | null {
  return recipientsOn(recipients, domain)[0] ?? null;
}

/**
 * Whether `domain` lines up with the From domain the way DMARC's relaxed alignment asks: the same domain, or one a
 * subdomain of the other (mail.airline.com signing for airline.com). Short public suffixes (co.uk) never count as the
 * shared part, so evil.co.uk doesn't line up with good.co.uk.
 */
export function aligned(domain: string | null, from: string | null): boolean {
  if (!domain || !from) return false;
  const a = domain.toLowerCase();
  const b = from.toLowerCase();
  if (a === b) return true;
  const [longer, shorter] = a.length > b.length ? [a, b] : [b, a];
  return shorter.includes(".") && !/^(co|com|org|net|ac|gov|edu)\.[a-z]{2}$/.test(shorter) && longer.endsWith(`.${shorter}`);
}

/**
 * The sender is who the From line says: DKIM passed for the From address's own domain, or SPF passed for an envelope
 * sender aligned with it (or DMARC passed, which is one of those). A pass for some other domain proves nothing about
 * From, since anyone can sign their own mail and put a stranger's address on it.
 *
 * A sender can write any header into their message, including made-up results. The receiving service adds its own
 * above everything that came with the mail, so only the first header of each name is read; one further down is the
 * sender's word, not the service's.
 */
export function senderVerified(headers: Header[] = [], fromEmail: string | null): boolean {
  const from = domainOf(fromEmail);
  if (!from) return false;
  const first = (name: string) => headers.find((h) => h.Name.toLowerCase() === name)?.Value ?? null;

  const spf = first("received-spf");
  if (spf && /^\s*pass\b/i.test(spf)) {
    const envelope = /envelope-from="?([^";\s]+)"?/i.exec(spf)?.[1] ?? null;
    if (aligned(domainOf(envelope), from)) return true;
  }
  // Postmark's spam check: DKIM_VALID_AU is a valid DKIM signature from the author's (the From address's) domain.
  const tests = first("x-spam-tests");
  if (tests && /\bDKIM_VALID_AU\b/.test(tests)) return true;
  const results = first("authentication-results");
  if (results) {
    if (/\bdmarc=pass\b/i.test(results) && aligned(/header\.from=([\w.-]+)/i.exec(results)?.[1] ?? null, from)) return true;
    for (const m of results.matchAll(/\bdkim=pass\b[^;]*?header\.(?:d|i)=@?([\w.-]+)/gi)) if (aligned(m[1]!, from)) return true;
    for (const m of results.matchAll(/\bspf=pass\b[^;]*?smtp\.mailfrom=(?:[^@\s;]*@)?([\w.-]+)/gi)) if (aligned(m[1]!, from)) return true;
  }
  return false;
}

/** An out-of-office, a bounce or a list mailing: read it if it must be, but never answer it (that's how mail loops). */
export function isAutomated(headers: Header[] = [], fromEmail: string | null): boolean {
  if (fromEmail && /^(mailer-daemon|postmaster|no-?reply|bounces?)\b/i.test(fromEmail)) return true;
  return headers.some((h) => {
    const name = h.Name.toLowerCase();
    if (name === "auto-submitted") return !/^\s*no\s*$/i.test(h.Value);
    if (name === "precedence") return /\b(bulk|junk|list|auto_reply)\b/i.test(h.Value);
    return name === "x-autoreply" || name === "x-autorespond" || name === "list-id";
  });
}

/**
 * A trip's own address is handle@domain, where the handle is the trip's name and a short random code
 * (japan-spring-k3x9), so it reads as the trip's and can't be guessed from the name alone. Always a valid username
 * shape, since usernames share the same addresses.
 */
export function tripHandle(name: string, code: string): string {
  const words = name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  // At most 24 characters of the name (with the code, within a username's 30), cut at a dash where one is near.
  let base = words.slice(0, 24);
  if (words.length > 24 && words[24] !== "-" && base.lastIndexOf("-") >= 12) base = base.slice(0, base.lastIndexOf("-"));
  base = base.replace(/-+$/, "") || "trip";
  return `${base}-${code.toLowerCase()}`;
}

/** The same address however it was written: trimmed, lower case. */
export const sameEmail = (a: string | null | undefined, b: string | null | undefined) =>
  Boolean(a && b && a.trim().toLowerCase() === b.trim().toLowerCase());
