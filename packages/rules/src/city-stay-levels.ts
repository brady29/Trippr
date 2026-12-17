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

  // Europe and North America (Feature 14, 2026-12-15). Estimates, not read from a source: each is how much more or
  // less a mid-range hotel night is generally known to cost in the city than elsewhere in its country, the same
  // comparison the figures above make. The country's own price level (World Bank) does the rest. Replace them with
  // measured ratios (Budget Your Trip, or the Inside Airbnb medians once the pipeline has run) when there are some.
  // Cities expected within 15% of their country (Lyon, Berlin, Madrid, Vienna, Prague, Lisbon...) have none.
  PAR: { factor: 1.45, basis: "Estimate: Paris rooms run well above the rest of France" },
  NIC: { factor: 1.2, basis: "Estimate: Nice and the Riviera above France's average" },
  LON: { factor: 1.5, basis: "Estimate: London about 1.5 to 2 times the rest of the UK; capped" },
  EDN: { factor: 1.25, basis: "Estimate: Edinburgh above the UK's average outside London" },
  VBB: { factor: 1.5, basis: "Estimate: Venice is Italy's dearest city for rooms; capped" },
  FLC: { factor: 1.3, basis: "Estimate: Florence well above Italy's average" },
  ROM: { factor: 1.2, basis: "Estimate: Rome above Italy's average" },
  MIL: { factor: 1.2, basis: "Estimate: Milan above Italy's average" },
  NPS: { factor: 0.85, basis: "Estimate: Naples below Italy's average" },
  BCN: { factor: 1.3, basis: "Estimate: Barcelona well above Spain's average" },
  PAL: { factor: 1.25, basis: "Estimate: Palma, a resort island's city, above Spain's average" },
  GRX: { factor: 0.85, basis: "Estimate: Granada below Spain's average" },
  AMS: { factor: 1.4, basis: "Estimate: Amsterdam well above the rest of the Netherlands" },
  BFB: { factor: 1.2, basis: "Estimate: Bruges, a small old town, well above Belgium's average" },
  MUC: { factor: 1.2, basis: "Estimate: Munich above Germany's average" },
  ZRH: { factor: 1.2, basis: "Estimate: Zurich above Switzerland's average" },
  GVA: { factor: 1.2, basis: "Estimate: Geneva above Switzerland's average" },
  KRA: { factor: 0.85, basis: "Estimate: Krakow below Warsaw" },
  DBV: { factor: 1.5, basis: "Estimate: Dubrovnik about twice Croatia's average in season; capped" },
  SPU: { factor: 1.2, basis: "Estimate: Split above Croatia's average" },
  IRL: { factor: 0.85, basis: "Estimate: Heraklion below Athens and the islands" },
  DUB: { factor: 1.35, basis: "Estimate: Dublin well above the rest of Ireland" },
  KEF: { factor: 1.2, basis: "Estimate: Reykjavik holds most of Iceland's rooms, at the top of its prices" },
  NYC: { factor: 1.5, basis: "Estimate: New York about 1.5 to 2 times the US average; capped" },
  SFO: { factor: 1.35, basis: "Estimate: San Francisco well above the US average" },
  BOS: { factor: 1.35, basis: "Estimate: Boston well above the US average" },
  HON: { factor: 1.5, basis: "Estimate: Honolulu well above the US average; capped" },
  WAS: { factor: 1.25, basis: "Estimate: Washington above the US average" },
  SEA: { factor: 1.2, basis: "Estimate: Seattle above the US average" },
  MIA: { factor: 1.2, basis: "Estimate: Miami above the US average" },
  LAS: { factor: 0.8, basis: "Estimate: Las Vegas rooms below the US average outside weekends" },
  SAT: { factor: 0.8, basis: "Estimate: San Antonio below the US average" },
  YVR: { factor: 1.3, basis: "Estimate: Vancouver well above Canada's average" },
  YTO: { factor: 1.2, basis: "Estimate: Toronto above Canada's average" },
  CUN: { factor: 1.5, basis: "Estimate: Cancun's hotel zone about twice Mexico's average; capped" },
  TQO: { factor: 1.5, basis: "Estimate: Tulum about twice Mexico's average; capped" },
  CSW: { factor: 1.5, basis: "Estimate: Los Cabos about twice Mexico's average; capped" },
  PLC: { factor: 1.3, basis: "Estimate: Playa del Carmen well above Mexico's average" },
  PVR: { factor: 1.2, basis: "Estimate: Puerto Vallarta above Mexico's average" },
  OAX: { factor: 0.85, basis: "Estimate: Oaxaca below Mexico's average" },
  PUJ: { factor: 1.5, basis: "Estimate: Punta Cana resorts well above the Dominican Republic's average; capped" },
};
