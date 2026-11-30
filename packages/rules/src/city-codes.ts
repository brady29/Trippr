/**
 * Three-letter codes for a new city, best first: the first three letters of its name, then its first letter
 * with two later consonants, then any two later letters, then any code at all. The same order the world data
 * script uses (scripts/world-data.py), so a town added by hand gets the kind of code its neighbours have.
 */
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

export function lettersOf(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[^A-Za-z]/g, "")
    .toUpperCase();
}

export function* cityCodeCandidates(name: string): Generator<string> {
  const letters = lettersOf(name) || "XXX";
  const first = letters[0]!;
  const rest = letters.slice(1);
  if (letters.length >= 3) yield letters.slice(0, 3);
  const consonants = [...rest].filter((c) => !"AEIOU".includes(c));
  const pool = consonants.length ? consonants : [...rest];
  for (let i = 0; i < pool.length; i++) for (let j = i + 1; j < pool.length; j++) yield first + pool[i] + pool[j];
  for (const a of rest || "X") for (const b of rest || "X") yield first + a + b;
  for (const a of LETTERS) for (const b of LETTERS) yield first + a + b;
  for (const lead of [...rest, ...LETTERS]) for (const a of LETTERS) for (const b of LETTERS) yield lead + a + b;
}

/** The first `n` distinct candidates. */
export function firstCityCodes(name: string, n: number): string[] {
  const out = new Set<string>();
  for (const code of cityCodeCandidates(name)) {
    out.add(code);
    if (out.size >= n) break;
  }
  return [...out];
}
