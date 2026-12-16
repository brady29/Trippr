/**
 * The language menus and signs are mostly written in, by country (ISO 3166-1 alpha-2), as a BCP 47 primary language
 * subtag. Used by the camera (spec feature 8) to start in Translate when the trip is somewhere whose language isn't the
 * member's. Countries not listed are unknown, and the camera then starts in What's this.
 */
export const COUNTRY_LANGUAGE: Readonly<Record<string, string>> = {
  // East Asia
  CN: "zh", HK: "zh", MO: "zh", TW: "zh", JP: "ja", KR: "ko", MN: "mn",
  // Southeast Asia
  TH: "th", VN: "vi", KH: "km", LA: "lo", MM: "my", MY: "ms", SG: "en", ID: "id", PH: "fil", BN: "ms", TL: "pt",
  // South and Central Asia
  IN: "hi", NP: "ne", LK: "si", BD: "bn", PK: "ur", BT: "dz", MV: "dv", KZ: "kk", UZ: "uz", KG: "ky", TJ: "tg", TM: "tk",
  // West Asia
  AE: "ar", SA: "ar", QA: "ar", OM: "ar", JO: "ar", LB: "ar", IL: "he", TR: "tr", IR: "fa", GE: "ka", AM: "hy", AZ: "az",
  // Europe
  GB: "en", IE: "en", FR: "fr", BE: "fr", CH: "de", DE: "de", AT: "de", NL: "nl", ES: "es", PT: "pt", IT: "it", GR: "el",
  SE: "sv", NO: "no", DK: "da", FI: "fi", IS: "is", PL: "pl", CZ: "cs", SK: "sk", HU: "hu", RO: "ro", BG: "bg", HR: "hr",
  SI: "sl", RS: "sr", UA: "uk", EE: "et", LV: "lv", LT: "lt", MT: "mt",
  // Americas
  US: "en", CA: "en", MX: "es", AR: "es", CL: "es", CO: "es", PE: "es", BR: "pt", CU: "es", CR: "es", GT: "es", EC: "es", UY: "es",
  // Africa and Oceania
  EG: "ar", MA: "ar", TN: "ar", ZA: "en", KE: "en", TZ: "sw", ET: "am", AU: "en", NZ: "en",
};

/** "en-CA" → "en"; "zh-Hant-TW" → "zh"; junk → null. */
export function primaryLanguage(tag: string | null | undefined): string | null {
  const m = /^([a-z]{2,3})(?:[-_]|$)/i.exec(tag?.trim() ?? "");
  return m ? m[1]!.toLowerCase() : null;
}

/** The main written language in a country, or null when Gadaboo doesn't know it. */
export const countryLanguage = (countryIso: string | null | undefined): string | null => (countryIso ? (COUNTRY_LANGUAGE[countryIso.toUpperCase()] ?? null) : null);

/**
 * Which camera mode to start in: Translate when the trip is somewhere whose language the member doesn't read (none of
 * their browser languages), otherwise What's this. With no trip country, What's this.
 */
export function cameraDefaultMode(countryIso: string | null | undefined, memberLanguages: readonly string[]): "translate" | "whats_this" {
  const local = countryLanguage(countryIso);
  if (!local) return "whats_this";
  const mine = new Set(memberLanguages.map(primaryLanguage).filter((l): l is string => Boolean(l)));
  if (!mine.size) mine.add("en");
  return mine.has(local) ? "whats_this" : "translate";
}
