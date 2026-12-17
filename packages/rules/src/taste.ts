import { INTERESTS, type Interest, type TripPace } from "./setup";

/**
 * Each person's taste quiz (spec feature 6), the pure parts: which catalogue places an interest covers, the persona
 * line written without a model, the group's interests, and the diet flags on ideas. Nothing here knows about the
 * graph or the network.
 */

/** What someone won't eat. Allergies are free text beside these. */
export const DIETS = ["vegetarian", "no_pork", "no_seafood", "no_spice"] as const;
export type Diet = (typeof DIETS)[number];
export const DIET_LABEL: Record<Diet, string> = {
  vegetarian: "Vegetarian",
  no_pork: "No pork",
  no_seafood: "No seafood",
  no_spice: "No spice",
};

/** Where someone would rather spend or save. */
export const SPEND_AREAS = ["stays", "food", "activities", "transport"] as const;
export type SpendArea = (typeof SPEND_AREAS)[number];

export const EATING = ["careful", "some", "anything"] as const;
export type AdventurousEating = (typeof EATING)[number];
export const EATING_LABEL: Record<AdventurousEating, string> = {
  careful: "Sticks to what I know",
  some: "Will try most things",
  anything: "Will eat anything once",
};

export const TONES = ["short", "chatty"] as const;
export type Tone = (typeof TONES)[number];

/** At most this many interests in the quiz. */
export const MAX_TASTE_TAGS = 5;

/**
 * The catalogue categories (pipelines/config/taxonomy.csv) each interest covers. An idea matches an interest when it
 * carries the interest as a tag, or its category is one of these. Colour tags that share a name with an interest
 * (food, culture, nature, sport) match by tag.
 */
export const INTEREST_CATEGORIES: Record<Interest, readonly string[]> = {
  food: ["restaurant", "street_food", "cafe", "dessert_bakery", "market"],
  culture: ["temple_shrine", "museum", "cultural_centre", "performance", "place_of_worship"],
  history: ["historic_site", "castle_palace", "monument", "temple_shrine", "museum"],
  nature: ["park_garden", "hike", "nature_spot", "viewpoint", "aquarium_zoo"],
  beaches: ["beach", "nature_spot"],
  nightlife: ["nightlife", "bar"],
  adventure: ["hike", "sport_activity", "theme_park"],
  shopping: ["shopping", "market", "electronics"],
  art: ["gallery", "museum", "performance"],
  relaxing: ["onsen_spa", "park_garden", "cafe"],
  sport: ["sports_venue", "sport_activity"],
  photography: ["viewpoint", "landmark", "nature_spot"],
};

export interface TastyThing {
  tags?: readonly string[] | null;
  category?: string | null;
}

/** Whether an idea fits an interest (or any other tag, matched by name). */
export function matchesTasteTag(idea: TastyThing, tag: string): boolean {
  if (idea.tags?.includes(tag)) return true;
  const categories = (INTEREST_CATEGORIES as Record<string, readonly string[] | undefined>)[tag];
  return Boolean(idea.category && (idea.category === tag || categories?.includes(idea.category)));
}

/** How many of someone's interests an idea fits. */
export const tasteMatches = (idea: TastyThing, tags: readonly string[]) => tags.filter((t) => matchesTasteTag(idea, t)).length;

/** The interests that cover a catalogue category, for the offline eval's synthetic quiz takers. */
export function interestsFor(category: string): Interest[] {
  return INTERESTS.filter((i) => INTEREST_CATEGORIES[i].includes(category));
}

/** The interests of everyone on a trip, most shared first (ties in the quiz's order). */
export function groupInterests(people: readonly { tags: readonly string[] }[]): Interest[] {
  const count = new Map<Interest, number>();
  for (const p of people) for (const t of new Set(p.tags)) if ((INTERESTS as readonly string[]).includes(t)) count.set(t as Interest, (count.get(t as Interest) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1] || INTERESTS.indexOf(a[0]) - INTERESTS.indexOf(b[0])).map(([t]) => t);
}

/** The pace most of the group picked; ties go to the slower one, so nobody is rushed. Null when nobody said. */
export function groupPace(people: readonly { pace?: TripPace | null }[]): TripPace | null {
  const order: TripPace[] = ["relaxed", "balanced", "packed"];
  const count = new Map<TripPace, number>();
  for (const p of people) if (p.pace) count.set(p.pace, (count.get(p.pace) ?? 0) + 1);
  if (!count.size) return null;
  return [...count].sort((a, b) => b[1] - a[1] || order.indexOf(a[0]) - order.indexOf(b[0]))[0]![0];
}

// --- the persona line without a model ------------------------------------------------------------------------

const NOUN: Record<Interest, string> = {
  food: "food lover",
  culture: "culture seeker",
  history: "history buff",
  nature: "outdoors type",
  beaches: "beach seeker",
  nightlife: "night owl",
  adventure: "thrill seeker",
  shopping: "market browser",
  art: "art lover",
  relaxing: "slow-morning type",
  sport: "sports fan",
  photography: "photo hunter",
};

const PACE_CLAUSE: Record<TripPace, string> = {
  relaxed: " who likes time to wander",
  balanced: "",
  packed: " who wants to see it all",
};

export interface PersonaAnswers {
  pace?: TripPace | null;
  tags?: readonly string[];
  splurge?: readonly string[];
}

/** A persona line from the answers alone, for when Gemini isn't set up or doesn't answer. Never mentions food notes. */
export function fallbackPersona(a: PersonaAnswers): string {
  const tags = (a.tags ?? []).filter((t): t is Interest => (INTERESTS as readonly string[]).includes(t));
  const first = tags[0] ? NOUN[tags[0]] : "curious traveller";
  const second = tags[1] ? ` and ${NOUN[tags[1]]}` : "";
  const pace = a.pace ? PACE_CLAUSE[a.pace] : "";
  const splurge = a.splurge?.includes("stays") ? ", happy to pay for a good bed" : a.splurge?.includes("food") ? ", happy to pay for a good meal" : "";
  const line = `${first}${second}${pace}${splurge}`;
  return line.charAt(0).toUpperCase() + line.slice(1);
}

// --- diet flags ----------------------------------------------------------------------------------------------

const FOOD_CATEGORIES = new Set(["restaurant", "street_food", "cafe", "dessert_bakery", "bar", "market"]);

const SEAFOOD = ["seafood", "fish", "sushi", "sashimi", "crab", "lobster", "shrimp", "prawn", "oyster", "clam", "mussel", "scallop", "squid", "octopus", "takoyaki", "eel", "unagi", "tsukiji", "poke", "ceviche"];
const PORK = ["pork", "bacon", "ham", "tonkatsu", "tonkotsu", "char siu", "chashu", "bak kut teh", "lechon", "babi", "siu mai", "xiaolongbao", "soup dumpling", "sausage"];
const MEAT = [...PORK, "beef", "steak", "steakhouse", "chicken", "duck", "lamb", "mutton", "goat", "bbq", "barbecue", "yakiniku", "yakitori", "burger", "kebab", "shawarma", "satay", "brisket", ...SEAFOOD];
const SPICE = ["spicy", "sichuan", "szechuan", "hot pot", "hotpot", "mala", "chili", "chilli", "kimchi", "tom yum", "vindaloo", "curry"];

/** Allergy words and the foods they usually hide in. */
const ALLERGENS: Record<string, string[]> = {
  shellfish: ["shellfish", "shrimp", "prawn", "crab", "lobster", "oyster", "clam", "mussel", "scallop", "seafood"],
  fish: ["fish", "sushi", "sashimi", "seafood", "unagi", "eel"],
  nut: ["nut", "peanut", "almond", "cashew", "walnut", "pistachio", "satay", "praline"],
  peanut: ["peanut", "satay", "pad thai"],
  gluten: ["gluten", "wheat", "bread", "bakery", "noodle", "ramen", "udon", "dumpling", "pasta", "pizza", "tempura"],
  wheat: ["wheat", "bread", "bakery", "noodle", "ramen", "udon", "dumpling", "pasta", "pizza"],
  dairy: ["dairy", "milk", "cheese", "cream", "gelato", "butter", "yogurt", "milk tea"],
  milk: ["milk", "cheese", "cream", "gelato", "butter", "yogurt"],
  lactose: ["milk", "cheese", "cream", "gelato", "butter"],
  egg: ["egg", "tamago", "custard", "omelette"],
  sesame: ["sesame", "tahini"],
  soy: ["soy", "tofu", "miso", "edamame"],
};

export interface DietFlag {
  kind: Diet | "allergy";
  /** "May have pork": a warning, never a promise either way. */
  label: string;
}

export interface DietIdea {
  title: string;
  category?: string | null;
  tags?: readonly string[] | null;
  /** Any other text about it (a summary, notes). */
  text?: string | null;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const has = (text: string, words: readonly string[]) => words.some((w) => new RegExp(`(^|[^a-z])${escape(w)}(e?s)?([^a-z]|$)`).test(text));

/** Whether an idea is about eating or drinking: its category or tag says so, or its title names food. */
export function isFoodIdea(idea: DietIdea): boolean {
  if (idea.category && FOOD_CATEGORIES.has(idea.category)) return true;
  if (idea.tags?.includes("food")) return true;
  return has(idea.title.toLowerCase(), ["restaurant", "food", "market", "breakfast", "lunch", "dinner", "street food", "ramen", "sushi", "noodle", "bbq", "barbecue", "hot pot", "hotpot"]);
}

/** The allergy terms in someone's free text ("peanuts, shellfish and eggs" becomes peanut, shellfish, egg). */
export function allergyTerms(allergies: string | null | undefined): string[] {
  if (!allergies) return [];
  const terms = allergies
    .toLowerCase()
    .split(/[,;/\n]|\band\b|\bor\b/)
    .map((t) => t.replace(/[^a-z ]/g, "").trim())
    .map((t) => t.replace(/ allergy$/, "").replace(/nuts$/, "nut").replace(/(?<=[a-z]{3})s$/, ""))
    .filter((t) => t.length >= 3);
  return [...new Set(terms)];
}

/**
 * Where an idea may clash with what someone won't eat. Only food ideas are checked, and only by the words in them,
 * so a flag is a "check first", never a promise; no flag is not a "safe".
 */
export function dietFlags(idea: DietIdea, taste: { diet?: readonly string[] | null; allergies?: string | null }): DietFlag[] {
  if (!isFoodIdea(idea)) return [];
  const text = [idea.title, idea.text ?? "", idea.category?.replace(/_/g, " ") ?? ""].join(" ").toLowerCase();
  const diet = new Set(taste.diet ?? []);
  const flags: DietFlag[] = [];
  if (diet.has("vegetarian") && has(text, MEAT)) flags.push({ kind: "vegetarian", label: "May not be vegetarian" });
  if (diet.has("no_pork") && has(text, PORK)) flags.push({ kind: "no_pork", label: "May have pork" });
  if (diet.has("no_seafood") && has(text, SEAFOOD)) flags.push({ kind: "no_seafood", label: "May have seafood" });
  if (diet.has("no_spice") && has(text, SPICE)) flags.push({ kind: "no_spice", label: "May be spicy" });
  for (const term of allergyTerms(taste.allergies)) {
    if (has(text, ALLERGENS[term] ?? ALLERGENS[term.split(" ").at(-1)!] ?? [term])) flags.push({ kind: "allergy", label: `May have ${term}` });
  }
  return flags;
}
