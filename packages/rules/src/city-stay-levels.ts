/**
 * Cities where a hotel night costs clearly more or less than the country's price level predicts. The estimate
 * multiplies a stop's modelled stay by its city's factor; a city not listed here is 1.
 *
 * Where the factors come from. Budget Your Trip's hotel pages give the median price of the 3-star hotels it lists
 * in a city (USD a night, before taxes), the same kind of figure for every city, so two cities of one country can
 * be compared. A factor is that city's median over the country's reference: Budget Your Trip's own figure for the
 * country where it has one (Indonesia 21, the Philippines 35), otherwise the middle of the country's cities when at
 * least three have a figure (Japan: 68, from seven cities). The figures were read from search excerpts of those
 * pages on 2026-12-05, not from the pages themselves.
 *
 * How far to trust them. This is one source, and its figures run lower than other sites' (a second source, Hotels
 * Combined, disagreed with it and with itself by up to three times), so only the comparison inside a country is
 * used, never the price itself. Factors are rounded to 0.05, kept between 0.75 and 1.5, and left out when under 15%
 * either way. Resort islands are the weakest: the source's own figure for Bali was unusable (28 hotels, an average
 * of 269), so Bali, Lombok, Labuan Bajo and Koh Samui rest on other figures that all point the same way, and take
 * the cap or the lowest ratio found. Left out for want of two comparable figures: every city in mainland China,
 * Hong Kong, Singapore, South Korea, Taiwan, Phuket, Boracay, Cebu, Ha Long and Sanya. Vietnam's and Malaysia's
 * cities came out within 15% of each other, so they have none.
 */
export interface CityStayFactor {
  /** The modelled stay is multiplied by this. */
  factor: number;
  /** What it rests on, for whoever checks it next. */
  basis: string;
}

export const CITY_STAY_MIN = 0.75;
export const CITY_STAY_MAX = 1.5;

export const CITY_STAY_FACTORS: Readonly<Record<string, CityStayFactor>> = {
  // Japan: medians of 3-star hotels, against 68 (the middle of Tokyo, Osaka, Kyoto, Sapporo, Fukuoka, Hiroshima, Naha).
  UKY: { factor: 1.35, basis: "Kyoto median 93 against Japan's 68" },
  TYO: { factor: 1.2, basis: "Tokyo median 80 against Japan's 68" },
  OSA: { factor: 0.85, basis: "Osaka median 58 against Japan's 68" },
  HIJ: { factor: 0.8, basis: "Hiroshima median 55 against Japan's 68" },
  OKA: { factor: 0.8, basis: "Naha median 54 against Japan's 68" },
  // Indonesia: the country's median is 21 and its average 28. The islands' figures are from other, rougher series.
  JOG: { factor: 0.75, basis: "Yogyakarta median 16 against Indonesia's 21" },
  DPS: { factor: 1.5, basis: "Bali about 73 on two other series against Indonesia's average of 28; capped" },
  LOP: { factor: 1.5, basis: "Lombok about 67 against Indonesia's average of 28; capped" },
  LBJ: { factor: 1.45, basis: "Labuan Bajo 40 to 51 against Indonesia's average of 28; the lowest ratio" },
  KOM: { factor: 1.45, basis: "Komodo is reached from Labuan Bajo and priced like it" },
  // The Philippines: the country's median is 35.
  ENI: { factor: 1.25, basis: "El Nido median 43 against the Philippines' 35" },
  // Thailand: no country figure; Koh Samui against Bangkok on two series (87 to 48, and 116 to 56).
  USM: { factor: 1.5, basis: "Koh Samui about 1.8 to 2 times Bangkok on two series; capped" },
};
