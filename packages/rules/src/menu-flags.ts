/**
 * Menu flags for the camera (spec feature 8): a translated dish is checked against the member's diet and allergies
 * (their taste profile, feature 6). The model lists what a dish contains or may contain, in plain English; the flags
 * are worked out here, so the same dish and profile always give the same flags.
 *
 * Nothing is ever called safe. A dish with no flags only means nothing was spotted, and every allergy flag carries
 * ALLERGY_WARNING.
 */

/** Shown with every allergy flag. */
export const ALLERGY_WARNING = "Check with staff. Translation can be wrong.";

export type MenuFlagKind = "allergy" | "diet";

export interface MenuFlag {
  kind: MenuFlagKind;
  /** "Contains pork", "May contain peanuts", "Spicy". */
  text: string;
  /** ALLERGY_WARNING on allergy flags, null on diet flags. */
  warning: string | null;
}

/** The food part of a member's taste profile, read defensively from whatever is stored. */
export interface FoodProfile {
  /** Diet choices as stored ("vegetarian", "no_pork", "no seafood", "halal", ...). */
  diet: string[];
  /** Allergies, one per entry ("peanuts", "shellfish"). */
  allergies: string[];
}

const MEAT = ["pork", "beef", "chicken", "duck", "goose", "lamb", "mutton", "goat", "veal", "meat", "bacon", "ham", "sausage", "lard", "offal", "liver", "blood", "gelatin", "bone broth"];
const SEAFOOD = ["fish", "seafood", "shrimp", "prawn", "crab", "lobster", "crayfish", "shellfish", "squid", "octopus", "cuttlefish", "clam", "oyster", "mussel", "scallop", "abalone", "sea cucumber", "anchovy", "fish sauce", "oyster sauce", "eel", "roe", "bonito", "dashi"];
const ANIMAL = ["egg", "milk", "dairy", "cheese", "butter", "cream", "yogurt", "ghee", "honey"];
const PORK = ["pork", "bacon", "ham", "lard", "char siu", "chashu"];
const SPICE = ["chili", "chilli", "chile", "spicy", "sichuan pepper", "hot pepper", "chili oil", "gochujang", "wasabi"];

/** Words each diet choice rules out, and how the flag reads. */
const DIETS: Record<string, { avoid: string[]; label?: (term: string, may: boolean) => string }> = {
  vegetarian: { avoid: [...MEAT, ...SEAFOOD] },
  vegan: { avoid: [...MEAT, ...SEAFOOD, ...ANIMAL] },
  pescatarian: { avoid: MEAT.filter((m) => m !== "gelatin") },
  "no pork": { avoid: PORK },
  halal: { avoid: [...PORK, "alcohol", "wine", "beer", "rice wine", "sake", "mirin"] },
  kosher: { avoid: [...PORK, "shellfish", "shrimp", "prawn", "crab", "lobster", "clam", "oyster", "mussel", "scallop", "squid", "octopus", "eel"] },
  "no beef": { avoid: ["beef", "veal"] },
  "no seafood": { avoid: SEAFOOD },
  "no fish": { avoid: ["fish", "fish sauce", "anchovy", "eel", "bonito", "dashi", "roe"] },
  "no shellfish": { avoid: ["shellfish", "shrimp", "prawn", "crab", "lobster", "crayfish", "clam", "oyster", "mussel", "scallop", "abalone", "oyster sauce"] },
  "no spice": { avoid: SPICE, label: (_term, may) => (may ? "May be spicy" : "Spicy") },
  "no alcohol": { avoid: ["alcohol", "wine", "beer", "rice wine", "sake", "mirin", "liquor", "baijiu", "soju"] },
  "no dairy": { avoid: ["milk", "dairy", "cheese", "butter", "cream", "yogurt", "ghee"] },
  "no egg": { avoid: ["egg"] },
  "gluten free": { avoid: ["gluten", "wheat", "flour", "noodle", "bread", "soy sauce", "barley", "seitan"] },
};

/** Allergy words that cover more than their own name. */
const ALLERGY_SYNONYMS: Record<string, string[]> = {
  peanut: ["peanut", "groundnut", "satay"],
  "tree nut": ["almond", "cashew", "walnut", "pecan", "pistachio", "hazelnut", "macadamia", "chestnut", "pine nut"],
  nut: ["peanut", "almond", "cashew", "walnut", "pecan", "pistachio", "hazelnut", "macadamia", "pine nut", "satay"],
  shellfish: ["shellfish", "shrimp", "prawn", "crab", "lobster", "crayfish", "clam", "oyster", "mussel", "scallop", "abalone", "oyster sauce"],
  crustacean: ["shrimp", "prawn", "crab", "lobster", "crayfish"],
  fish: ["fish", "fish sauce", "anchovy", "eel", "bonito", "dashi"],
  seafood: SEAFOOD,
  gluten: ["gluten", "wheat", "flour", "noodle", "bread", "soy sauce", "barley", "seitan"],
  wheat: ["wheat", "flour", "noodle", "bread", "soy sauce", "seitan"],
  soy: ["soy", "soya", "tofu", "soy sauce", "miso", "edamame"],
  dairy: ["milk", "dairy", "cheese", "butter", "cream", "yogurt", "ghee"],
  milk: ["milk", "dairy", "cheese", "butter", "cream", "yogurt", "ghee"],
  egg: ["egg"],
  sesame: ["sesame", "tahini"],
  mustard: ["mustard"],
  msg: ["msg", "monosodium glutamate"],
};

/** Lower case, "_" and "-" as spaces, one space between words, a leading "no-" kept as "no ". */
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/[^\p{L}\p{N} ]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

/** "peanuts" → "peanut", "anchovies" → "anchovy", "dishes" → "dish". */
const singular = (w: string) =>
  w.length > 3 && w.endsWith("ies") ? `${w.slice(0, -3)}y` : w.length > 4 && /(sh|ch|ss|x)es$/.test(w) ? w.slice(0, -2) : w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w;
const singularPhrase = (s: string) => norm(s).split(" ").map(singular).join(" ");

/** Whether an ingredient the model named is the term (or the term is a whole word or phrase inside it). */
export function ingredientMatches(ingredient: string, term: string): boolean {
  const a = ` ${singularPhrase(ingredient)} `;
  const b = singularPhrase(term);
  if (!b) return false;
  return a.includes(` ${b} `);
}

const asStrings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : typeof v === "string" ? v.split(/[,;/\n]+|\band\b/i) : [];

/**
 * The food part of a stored taste profile (User.tasteJson: `{diet[], allergies}` among other things), or null when
 * there's nothing to check against. Anything unexpected is ignored: allergies can be free text or a list.
 */
export function foodProfile(stored: unknown): FoodProfile | null {
  let value = stored;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const clean = (list: string[]) => [...new Set(list.map(norm).filter((s) => s && s.length <= 60 && s !== "none"))].slice(0, 20);
  const diet = clean(asStrings(v.diet));
  const allergies = clean(asStrings(v.allergies));
  return diet.length || allergies.length ? { diet, allergies } : null;
}

/** The words one diet choice rules out: a known diet, or "no <thing>" / "<thing>" meaning that thing. */
function dietRule(choice: string): { avoid: string[]; label?: (term: string, may: boolean) => string } {
  const known = DIETS[choice] ?? DIETS[choice.replace(/^non /, "no ")] ?? DIETS[`no ${choice}`];
  if (known) return known;
  const thing = choice.replace(/^(no|without|avoid|avoids) /, "").trim();
  return { avoid: thing ? [thing] : [] };
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * The flags for one dish: what it contains or may contain that clashes with the member's allergies (first) and diet.
 * Each flag once; an allergy flag wins over the same diet flag.
 */
export function menuFlags(dish: { contains?: readonly string[]; mayContain?: readonly string[] }, profile: FoodProfile | null): MenuFlag[] {
  if (!profile) return [];
  const contains = (dish.contains ?? []).filter((s) => typeof s === "string").map(norm).filter(Boolean);
  const may = (dish.mayContain ?? []).filter((s) => typeof s === "string").map(norm).filter((s) => s && !contains.includes(s));
  const out: MenuFlag[] = [];
  const seen = new Set<string>();
  const add = (flag: MenuFlag) => {
    const key = flag.text.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(flag);
  };
  const scan = (terms: string[], kind: MenuFlagKind, label?: (term: string, may: boolean) => string) => {
    for (const [list, maybe] of [[contains, false], [may, true]] as const) {
      for (const ingredient of list) {
        if (!terms.some((t) => ingredientMatches(ingredient, t))) continue;
        const text = label ? label(ingredient, maybe) : `${maybe ? "May contain" : "Contains"} ${ingredient}`;
        add({ kind, text: capital(text), warning: kind === "allergy" ? ALLERGY_WARNING : null });
      }
    }
  };
  for (const allergy of profile.allergies) {
    const key = singularPhrase(allergy);
    if (!key) continue;
    scan(ALLERGY_SYNONYMS[key] ?? [allergy], "allergy");
  }
  for (const choice of profile.diet) {
    const rule = dietRule(norm(choice));
    scan(rule.avoid, "diet", rule.label);
  }
  return out;
}

/** Words that would tell someone a dish is fine to eat. The camera never says that. */
const SAFE_WORDS = /\b(safe|allergen[- ]free|allergy[- ]free|free (of|from) (all )?allergens?|no allergens?|suitable for (people with )?allergies)\b/i;

/** A note with every sentence that calls something safe taken out. */
export function withoutSafeClaims(text: string): string {
  return text
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) => !SAFE_WORDS.test(sentence))
    .join(" ")
    .trim();
}

export const claimsSafe = (text: string) => SAFE_WORDS.test(text);
