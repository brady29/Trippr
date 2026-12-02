/**
 * Shared expenses: who paid, who owes whom, and the fewest payments that
 * settle the group up. Pure functions shared by the API (which stores the
 * computed shares) and the browser (which previews them as you type).
 *
 * Money is integer minor units ("cents"; for currencies without minor units,
 * whole units). Each expense keeps the amount in the currency it was paid in
 * and its value in the trip's ledger currency at the rate entered with it;
 * shares and balances are in the ledger currency, so they always add up.
 */

export type SplitMode = "equal" | "shares" | "exact";

export interface Share {
  personId: string;
  /** Ledger-currency cents this person owes for the expense. */
  cents: number;
}

/**
 * Every currency a trip can meet, with its minor units and, for the common ones, a rough rate to CAD for prefilling
 * the form (the Bank of Canada's daily rates replace them where it publishes one). Without a rate the form asks for it.
 */
export const CURRENCIES: Record<string, { name: string; decimals: number; cad?: number }> = {
  CAD: { name: "Canadian dollar", decimals: 2, cad: 1 },
  USD: { name: "US dollar", decimals: 2, cad: 1.38 },
  EUR: { name: "Euro", decimals: 2, cad: 1.5 },
  GBP: { name: "Pound sterling", decimals: 2, cad: 1.75 },
  AUD: { name: "Australian dollar", decimals: 2, cad: 0.9 },
  NZD: { name: "New Zealand dollar", decimals: 2, cad: 0.82 },
  CNY: { name: "Chinese yuan", decimals: 2, cad: 0.19 },
  HKD: { name: "Hong Kong dollar", decimals: 2, cad: 0.177 },
  MOP: { name: "Macanese pataca", decimals: 2, cad: 0.172 },
  TWD: { name: "New Taiwan dollar", decimals: 0, cad: 0.043 },
  JPY: { name: "Japanese yen", decimals: 0, cad: 0.0092 },
  KRW: { name: "South Korean won", decimals: 0, cad: 0.00097 },
  MNT: { name: "Mongolian tögrög", decimals: 0, cad: 0.0004 },
  VND: { name: "Vietnamese đồng", decimals: 0, cad: 0.000054 },
  THB: { name: "Thai baht", decimals: 2, cad: 0.039 },
  LAK: { name: "Lao kip", decimals: 0, cad: 0.000064 },
  KHR: { name: "Cambodian riel", decimals: 0, cad: 0.00034 },
  MYR: { name: "Malaysian ringgit", decimals: 2, cad: 0.31 },
  SGD: { name: "Singapore dollar", decimals: 2, cad: 1.03 },
  BND: { name: "Brunei dollar", decimals: 2, cad: 1.03 },
  IDR: { name: "Indonesian rupiah", decimals: 0, cad: 0.000085 },
  PHP: { name: "Philippine peso", decimals: 2, cad: 0.024 },
  NPR: { name: "Nepalese rupee", decimals: 2, cad: 0.0101 },
  LKR: { name: "Sri Lankan rupee", decimals: 2, cad: 0.0046 },
  MVR: { name: "Maldivian rufiyaa", decimals: 2, cad: 0.089 },
  // The rest of the world (names and minor units from GeoNames and ISO 4217).
  AED: { name: "United Arab Emirates dirham", decimals: 2, cad: 0.375 },
  AFN: { name: "Afghanistan afghani", decimals: 2 },
  ALL: { name: "Albania lek", decimals: 2 },
  AMD: { name: "Armenia dram", decimals: 2 },
  ANG: { name: "Netherlands Antillean guilder", decimals: 2 },
  AOA: { name: "Angola kwanza", decimals: 2 },
  ARS: { name: "Argentina peso", decimals: 2 },
  AWG: { name: "Aruba guilder", decimals: 2 },
  AZN: { name: "Azerbaijan manat", decimals: 2 },
  BAM: { name: "Bosnia and Herzegovina marka", decimals: 2 },
  BBD: { name: "Barbados dollar", decimals: 2 },
  BDT: { name: "Bangladesh taka", decimals: 2 },
  BGN: { name: "Bulgaria lev", decimals: 2 },
  BHD: { name: "Bahrain dinar", decimals: 3 },
  BIF: { name: "Burundi franc", decimals: 0 },
  BMD: { name: "Bermuda dollar", decimals: 2 },
  BOB: { name: "Bolivia boliviano", decimals: 2 },
  BRL: { name: "Brazil real", decimals: 2, cad: 0.25 },
  BSD: { name: "Bahamas dollar", decimals: 2 },
  BTN: { name: "Bhutan ngultrum", decimals: 2 },
  BWP: { name: "Botswana pula", decimals: 2 },
  BYN: { name: "Belarus belarusian ruble", decimals: 2 },
  BZD: { name: "Belize dollar", decimals: 2 },
  CDF: { name: "Democratic Republic of the Congo franc", decimals: 2 },
  CHF: { name: "Switzerland franc", decimals: 2, cad: 1.7 },
  CLP: { name: "Chile peso", decimals: 0, cad: 0.0015 },
  COP: { name: "Colombia peso", decimals: 2, cad: 0.00034 },
  CRC: { name: "Costa Rica colon", decimals: 2 },
  CUP: { name: "Cuba peso", decimals: 2 },
  CVE: { name: "Cabo Verde escudo", decimals: 2 },
  CZK: { name: "Czechia koruna", decimals: 2, cad: 0.06 },
  DJF: { name: "Djibouti franc", decimals: 0 },
  DKK: { name: "Denmark krone", decimals: 2, cad: 0.21 },
  DOP: { name: "Dominican Republic peso", decimals: 2 },
  DZD: { name: "Algeria dinar", decimals: 2 },
  EGP: { name: "Egypt pound", decimals: 2, cad: 0.028 },
  ERN: { name: "Eritrea nakfa", decimals: 2 },
  ETB: { name: "Ethiopia birr", decimals: 2 },
  FJD: { name: "Fiji dollar", decimals: 2 },
  FKP: { name: "Falkland Islands pound", decimals: 2 },
  GEL: { name: "Georgia lari", decimals: 2 },
  GHS: { name: "Ghana cedi", decimals: 2 },
  GIP: { name: "Gibraltar pound", decimals: 2 },
  GMD: { name: "Gambia dalasi", decimals: 2 },
  GNF: { name: "Guinea franc", decimals: 0 },
  GTQ: { name: "Guatemala quetzal", decimals: 2 },
  GYD: { name: "Guyana dollar", decimals: 2 },
  HNL: { name: "Honduras lempira", decimals: 2 },
  HTG: { name: "Haiti gourde", decimals: 2 },
  HUF: { name: "Hungary forint", decimals: 2, cad: 0.0039 },
  ILS: { name: "Israel shekel", decimals: 2, cad: 0.38 },
  INR: { name: "India rupee", decimals: 2, cad: 0.016 },
  IQD: { name: "Iraq dinar", decimals: 3 },
  IRR: { name: "Iran rial", decimals: 2 },
  ISK: { name: "Iceland krona", decimals: 0, cad: 0.01 },
  JMD: { name: "Jamaica dollar", decimals: 2 },
  JOD: { name: "Jordan dinar", decimals: 3 },
  KES: { name: "Kenya shilling", decimals: 2, cad: 0.0107 },
  KGS: { name: "Kyrgyzstan som", decimals: 2 },
  KMF: { name: "Comoros franc", decimals: 0 },
  KPW: { name: "North Korea won", decimals: 2 },
  KWD: { name: "Kuwait dinar", decimals: 3 },
  KYD: { name: "Cayman Islands dollar", decimals: 2 },
  KZT: { name: "Kazakhstan tenge", decimals: 2 },
  LBP: { name: "Lebanon pound", decimals: 2 },
  LRD: { name: "Liberia dollar", decimals: 2 },
  LSL: { name: "Lesotho loti", decimals: 2 },
  LYD: { name: "Libya dinar", decimals: 3 },
  MAD: { name: "Morocco dirham", decimals: 2, cad: 0.15 },
  MDL: { name: "Moldova leu", decimals: 2 },
  MGA: { name: "Madagascar ariary", decimals: 2 },
  MKD: { name: "North Macedonia denar", decimals: 2 },
  MMK: { name: "Myanmar kyat", decimals: 2 },
  MRU: { name: "Mauritania ouguiya", decimals: 2 },
  MUR: { name: "Mauritius rupee", decimals: 2 },
  MWK: { name: "Malawi kwacha", decimals: 2 },
  MXN: { name: "Mexico peso", decimals: 2, cad: 0.075 },
  MZN: { name: "Mozambique metical", decimals: 2 },
  NAD: { name: "Namibia dollar", decimals: 2 },
  NGN: { name: "Nigeria naira", decimals: 2 },
  NIO: { name: "Nicaragua cordoba", decimals: 2 },
  NOK: { name: "Norway krone", decimals: 2, cad: 0.13 },
  OMR: { name: "Oman rial", decimals: 3 },
  PAB: { name: "Panama balboa", decimals: 2 },
  PEN: { name: "Peru sol", decimals: 2, cad: 0.39 },
  PGK: { name: "Papua New Guinea kina", decimals: 2 },
  PKR: { name: "Pakistan rupee", decimals: 2 },
  PLN: { name: "Poland zloty", decimals: 2, cad: 0.37 },
  PYG: { name: "Paraguay guarani", decimals: 0 },
  QAR: { name: "Qatar rial", decimals: 2 },
  RON: { name: "Romania leu", decimals: 2 },
  RSD: { name: "Serbia and Montenegro dinar", decimals: 2 },
  RUB: { name: "Russia ruble", decimals: 2 },
  RWF: { name: "Rwanda franc", decimals: 0 },
  SAR: { name: "Saudi Arabia rial", decimals: 2, cad: 0.37 },
  SBD: { name: "Solomon Islands dollar", decimals: 2 },
  SCR: { name: "Seychelles rupee", decimals: 2 },
  SDG: { name: "Sudan pound", decimals: 2 },
  SEK: { name: "Sweden krona", decimals: 2, cad: 0.14 },
  SHP: { name: "Saint Helena pound", decimals: 2 },
  SLE: { name: "Sierra Leone leone", decimals: 2 },
  SOS: { name: "Somalia shilling", decimals: 2 },
  SRD: { name: "Suriname dollar", decimals: 2 },
  SSP: { name: "South Sudan pound", decimals: 2 },
  STN: { name: "Sao Tome and Principe dobra", decimals: 2 },
  SYP: { name: "Syria pound", decimals: 2 },
  SZL: { name: "Eswatini lilangeni", decimals: 2 },
  TJS: { name: "Tajikistan somoni", decimals: 2 },
  TMT: { name: "Turkmenistan manat", decimals: 2 },
  TND: { name: "Tunisia dinar", decimals: 3 },
  TOP: { name: "Tongan paʻanga", decimals: 2 },
  TRY: { name: "Turkey lira", decimals: 2, cad: 0.033 },
  TTD: { name: "Trinidad and Tobago dollar", decimals: 2 },
  TZS: { name: "Tanzania shilling", decimals: 2 },
  UAH: { name: "Ukraine hryvnia", decimals: 2 },
  UGX: { name: "Uganda shilling", decimals: 0 },
  UYU: { name: "Uruguay peso", decimals: 2 },
  UZS: { name: "Uzbekistan som", decimals: 2 },
  VES: { name: "Venezuela bolivar soberano", decimals: 2 },
  VUV: { name: "Vanuatu vatu", decimals: 0 },
  WST: { name: "Samoa tala", decimals: 2 },
  XAF: { name: "Central African CFA franc", decimals: 0 },
  XCD: { name: "East Caribbean dollar", decimals: 2 },
  XCG: { name: "Curacao guilder", decimals: 2 },
  XOF: { name: "West African CFA franc", decimals: 0 },
  XPF: { name: "CFP franc", decimals: 0 },
  YER: { name: "Yemen rial", decimals: 2 },
  ZAR: { name: "South Africa rand", decimals: 2, cad: 0.078 },
  ZMW: { name: "Zambia kwacha", decimals: 2 },
  ZWG: { name: "Zimbabwe zimbabwe gold", decimals: 2 },
};

export const decimalsOf = (currency: string) => CURRENCIES[currency]?.decimals ?? 2;

/** A starting rate: how many `to` one `from` buys, from the rough table. The person can change it to match their statement. */
export function defaultRate(from: string, to: string): number | null {
  if (from === to) return 1;
  const a = CURRENCIES[from]?.cad;
  const b = CURRENCIES[to]?.cad;
  if (!a || !b) return null;
  return a / b;
}

/** Minor units of `from` converted to minor units of `to` at `rate` (to per from). */
export function convertMinor(amount: number, from: string, to: string, rate: number): number {
  if (from === to) return amount;
  const major = amount / 10 ** decimalsOf(from);
  return Math.round(major * rate * 10 ** decimalsOf(to));
}

/** "1,234.50" style text for minor units. */
export function formatMoney(amount: number, currency: string, options: { code?: boolean } = {}): string {
  const d = decimalsOf(currency);
  const text = (amount / 10 ** d).toLocaleString("en-CA", { minimumFractionDigits: d, maximumFractionDigits: d });
  return options.code === false ? text : `${text} ${currency}`;
}

/** Parse "1,234.5" typed in a form into minor units; null when it isn't a positive amount. */
export function parseMoney(text: string, currency: string): number | null {
  const cleaned = text.replace(/[\s,]/g, "");
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
  const value = Math.round(Number(cleaned) * 10 ** decimalsOf(currency));
  return value > 0 ? value : null;
}

/**
 * Split `total` cents between people. Equal and weighted splits hand any
 * leftover cents out one at a time, starting with the people listed first, so
 * the shares always add up to the total exactly.
 */
export function splitEqual(total: number, personIds: readonly string[]): Share[] {
  return splitByWeights(
    total,
    personIds.map((personId) => ({ personId, weight: 1 })),
  );
}

export function splitByWeights(total: number, weights: readonly { personId: string; weight: number }[]): Share[] {
  const live = weights.filter((w) => w.weight > 0);
  const sum = live.reduce((s, w) => s + w.weight, 0);
  if (!live.length || sum <= 0) throw new Error("Split the expense between at least one person");
  const shares = live.map((w) => ({ personId: w.personId, cents: Math.floor((total * w.weight) / sum), exact: (total * w.weight) / sum }));
  let left = total - shares.reduce((s, x) => s + x.cents, 0);
  // Largest remainders first; ties keep the listed order.
  const order = shares.map((s, i) => ({ i, rem: s.exact - s.cents })).sort((a, b) => b.rem - a.rem || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    shares[i]!.cents++;
    left--;
  }
  return shares.map(({ personId, cents }) => ({ personId, cents }));
}

/** Exact amounts must add up to the total (within one cent per person, which is put on the largest share). */
export function splitExact(total: number, amounts: readonly Share[]): Share[] {
  const live = amounts.filter((a) => a.cents > 0);
  if (!live.length) throw new Error("Split the expense between at least one person");
  const sum = live.reduce((s, a) => s + a.cents, 0);
  if (Math.abs(sum - total) > live.length) throw new Error("The amounts don't add up to the total");
  const shares = live.map((a) => ({ ...a }));
  // The rounding gap goes on the largest share, so no share can go below zero.
  const largest = shares.reduce((best, s, i) => (s.cents > shares[best]!.cents ? i : best), 0);
  shares[largest]!.cents += total - sum;
  return shares;
}

export interface LedgerEntry {
  paidBy: string;
  /** Ledger-currency cents. */
  amount: number;
  shares: readonly Share[];
}

export interface Balance {
  personId: string;
  /** What they paid for the group (ledger cents). */
  paid: number;
  /** Their share of everything (ledger cents). */
  owed: number;
  /** paid - owed: positive means the group owes them. */
  net: number;
}

/** Everyone's balance; people with no expenses at all are included with zeros when listed in `people`. */
export function balances(entries: readonly LedgerEntry[], people: readonly string[] = []): Balance[] {
  const map = new Map<string, Balance>();
  const get = (personId: string) => {
    let b = map.get(personId);
    if (!b) {
      b = { personId, paid: 0, owed: 0, net: 0 };
      map.set(personId, b);
    }
    return b;
  };
  for (const id of people) get(id);
  for (const e of entries) {
    get(e.paidBy).paid += e.amount;
    for (const s of e.shares) get(s.personId).owed += s.cents;
  }
  for (const b of map.values()) b.net = b.paid - b.owed;
  return [...map.values()];
}

export interface Transfer {
  from: string;
  to: string;
  cents: number;
}

/**
 * The payments that settle everyone up: the person who owes most pays the
 * person owed most, repeatedly. At most one payment fewer than the number of
 * people with a balance, and usually far fewer.
 */
export function settleUp(list: readonly Balance[]): Transfer[] {
  const debtors = list.filter((b) => b.net < 0).map((b) => ({ id: b.personId, left: -b.net }));
  const creditors = list.filter((b) => b.net > 0).map((b) => ({ id: b.personId, left: b.net }));
  const byLeft = (a: { id: string; left: number }, b: { id: string; left: number }) => b.left - a.left || a.id.localeCompare(b.id);
  const transfers: Transfer[] = [];
  for (;;) {
    debtors.sort(byLeft);
    creditors.sort(byLeft);
    const d = debtors[0];
    const c = creditors[0];
    if (!d || !c || d.left <= 0 || c.left <= 0) break;
    const cents = Math.min(d.left, c.left);
    transfers.push({ from: d.id, to: c.id, cents });
    d.left -= cents;
    c.left -= cents;
    if (d.left === 0) debtors.shift();
    if (c.left === 0) creditors.shift();
  }
  return transfers;
}

export const EXPENSE_CATEGORIES = ["food", "stay", "transport", "activities", "shopping", "fees", "other"] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export const EXPENSE_CATEGORY_LABEL: Record<ExpenseCategory, string> = {
  food: "Food and drink",
  stay: "Places to stay",
  transport: "Getting around",
  activities: "Activities",
  shopping: "Shopping",
  fees: "Visas and fees",
  other: "Other",
};
