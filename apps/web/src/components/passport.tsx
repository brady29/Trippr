import { useId, type CSSProperties, type ReactNode } from "react";

/*
 * The passport on the welcome page: the cover and a visa page of the country someone is based in, which the sample
 * trip's stamps land on as they scroll. These are illustrations. A cover takes its country's colour and wording
 * (its name and the word for passport, in its own languages), and the same plain globe stands in for every
 * country's arms: no official seal or emblem is copied.
 */

const NAVY = "#1b2845";
const BURGUNDY = "#5c1a29";
const GREEN = "#1c4a34";
const RED = "#9c1c2b";
const BLACK = "#15161a";
const GOLD = "#d8b566";
const SILVER = "#d9dce2";

export interface PassportLook {
  /** The cover's colour. */
  cover: string;
  /** The foil the lettering is stamped in. */
  foil: string;
  /** The country's name as its cover says it, a line at a time. */
  title: string[];
  /** The word for passport, in the cover's languages, a line at a time. */
  word: string[];
}

type Entry = [cover: string, title: string[], word: string[], foil?: string];

/** The covers drawn from the country's own: colour and wording. Everything else gets the plain one below. */
const COVERS: Record<string, Entry> = {
  CA: [NAVY, ["CANADA"], ["PASSPORT", "PASSEPORT"]],
  US: [NAVY, ["UNITED STATES", "OF AMERICA"], ["PASSPORT"]],
  GB: [NAVY, ["UNITED KINGDOM OF", "GREAT BRITAIN AND", "NORTHERN IRELAND"], ["BRITISH PASSPORT"]],
  AU: [NAVY, ["AUSTRALIA"], ["PASSPORT"]],
  NZ: [BLACK, ["NEW ZEALAND", "AOTEAROA"], ["PASSPORT", "URUWHENUA"], SILVER],
  IE: [BURGUNDY, ["ÉIRE", "IRELAND"], ["PAS", "PASSPORT"]],
  FR: [BURGUNDY, ["UNION EUROPÉENNE", "RÉPUBLIQUE FRANÇAISE"], ["PASSEPORT"]],
  DE: [BURGUNDY, ["EUROPÄISCHE UNION", "BUNDESREPUBLIK", "DEUTSCHLAND"], ["REISEPASS"]],
  IT: [BURGUNDY, ["UNIONE EUROPEA", "REPUBBLICA ITALIANA"], ["PASSAPORTO"]],
  ES: [BURGUNDY, ["UNIÓN EUROPEA", "ESPAÑA"], ["PASAPORTE"]],
  PT: [BURGUNDY, ["UNIÃO EUROPEIA", "PORTUGAL"], ["PASSAPORTE"]],
  NL: [BURGUNDY, ["EUROPESE UNIE", "KONINKRIJK DER", "NEDERLANDEN"], ["PASPOORT"]],
  BE: [BURGUNDY, ["BELGIË", "BELGIQUE", "BELGIEN"], ["PASPOORT", "PASSEPORT", "REISEPASS"]],
  AT: [BURGUNDY, ["EUROPÄISCHE UNION", "REPUBLIK ÖSTERREICH"], ["REISEPASS"]],
  SE: [BURGUNDY, ["EUROPEISKA UNIONEN", "SVERIGE"], ["PASS"]],
  DK: [BURGUNDY, ["DEN EUROPÆISKE UNION", "DANMARK"], ["PAS"]],
  FI: [BURGUNDY, ["EUROOPAN UNIONI", "SUOMI · FINLAND"], ["PASSI · PASS"]],
  PL: [BURGUNDY, ["UNIA EUROPEJSKA", "RZECZPOSPOLITA", "POLSKA"], ["PASZPORT"]],
  GR: [BURGUNDY, ["ΕΥΡΩΠΑΪΚΗ ΕΝΩΣΗ", "ΕΛΛΗΝΙΚΗ ΔΗΜΟΚΡΑΤΙΑ"], ["ΔΙΑΒΑΤΗΡΙΟ"]],
  CZ: [BURGUNDY, ["EVROPSKÁ UNIE", "ČESKÁ REPUBLIKA"], ["CESTOVNÍ PAS"]],
  CH: ["#c21d2b", ["SCHWEIZ · SUISSE", "SVIZZERA · SVIZRA", "SWITZERLAND"], ["PASS · PASSEPORT", "PASSAPORTO", "PASSAPORT · PASSPORT"], "#ffffff"],
  NO: [RED, ["NORGE · NOREG", "NORWAY"], ["PASS · PASSPORT"]],
  TR: [BURGUNDY, ["TÜRKİYE CUMHURİYETİ"], ["PASAPORT", "PASSPORT"]],
  RU: [RED, ["РОССИЙСКАЯ", "ФЕДЕРАЦИЯ"], ["ПАСПОРТ"]],
  UA: [NAVY, ["УКРАЇНА", "UKRAINE"], ["ПАСПОРТ", "PASSPORT"]],
  JP: [RED, ["日本国", "JAPAN"], ["旅券", "PASSPORT"]],
  CN: ["#6b1626", ["中华人民共和国"], ["护照", "PASSPORT"]],
  KR: [NAVY, ["대한민국", "REPUBLIC OF KOREA"], ["여권", "PASSPORT"]],
  TW: [GREEN, ["中華民國", "TAIWAN"], ["護照", "PASSPORT"]],
  IN: [NAVY, ["भारत गणराज्य", "REPUBLIC OF INDIA"], ["पासपोर्ट", "PASSPORT"]],
  SG: [RED, ["REPUBLIC OF", "SINGAPORE"], ["PASSPORT"]],
  MY: [RED, ["MALAYSIA"], ["PASPORT"]],
  TH: ["#5a2230", ["ประเทศไทย", "THAILAND"], ["หนังสือเดินทาง", "PASSPORT"]],
  PH: ["#5a2230", ["PILIPINAS"], ["PASAPORTE"]],
  AE: [NAVY, ["الإمارات العربية المتحدة", "UNITED ARAB EMIRATES"], ["جواز سفر", "PASSPORT"]],
  SA: [GREEN, ["المملكة العربية السعودية", "KINGDOM OF", "SAUDI ARABIA"], ["جواز سفر", "PASSPORT"]],
  EG: [GREEN, ["جمهورية مصر العربية", "ARAB REPUBLIC", "OF EGYPT"], ["جواز سفر", "PASSPORT"]],
  IL: [NAVY, ["מדינת ישראל", "STATE OF ISRAEL"], ["דרכון", "PASSPORT"]],
  PK: [GREEN, ["ISLAMIC REPUBLIC", "OF PAKISTAN"], ["PASSPORT"]],
  BD: [GREEN, ["PEOPLE'S REPUBLIC", "OF BANGLADESH"], ["PASSPORT"]],
  ZA: [GREEN, ["REPUBLIC OF", "SOUTH AFRICA"], ["PASSPORT", "PASSEPORT"]],
  NG: [GREEN, ["FEDERAL REPUBLIC", "OF NIGERIA"], ["PASSPORT"]],
  MX: [GREEN, ["MÉXICO"], ["PASAPORTE"]],
  BR: ["#1d3a6b", ["REPÚBLICA FEDERATIVA", "DO BRASIL"], ["PASSAPORTE"]],
  AR: ["#1d3a6b", ["REPÚBLICA ARGENTINA"], ["PASAPORTE"]],
};

/** European Union members without a cover of their own above: burgundy, like the rest of the Union's. */
const EU_BURGUNDY = new Set(["BG", "CY", "EE", "HU", "LT", "LU", "LV", "MT", "RO", "SI", "SK"]);

/** A name broken into lines of about `max` letters, at its spaces. */
export function wrapName(name: string, max = 16): string[] {
  const lines: string[] = [];
  for (const word of name.toUpperCase().split(/\s+/).filter(Boolean)) {
    const last = lines.at(-1);
    if (last !== undefined && `${last} ${word}`.length <= max) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines.slice(0, 3);
}

/** How a country's passport looks; with no country (nobody has said where they are based yet), a plain navy one. */
export function passportLook(iso: string | null | undefined, countryName?: string | null): PassportLook {
  const entry = iso ? COVERS[iso.toUpperCase()] : undefined;
  if (entry) return { cover: entry[0], title: entry[1], word: entry[2], foil: entry[3] ?? GOLD };
  return {
    cover: iso && EU_BURGUNDY.has(iso.toUpperCase()) ? BURGUNDY : NAVY,
    foil: GOLD,
    title: countryName ? wrapName(countryName) : [],
    word: ["PASSPORT"],
  };
}

const FONT = 'var(--font-public-sans), ui-sans-serif, "Segoe UI", "Noto Sans", "Microsoft YaHei", "PingFang SC", "Hiragino Sans", "Malgun Gothic", "Nirmala UI", "Leelawadee UI", sans-serif';

const within = (cp: number, ranges: [number, number][]) => ranges.some(([from, to]) => cp >= from && cp <= to);
/** Chinese, Japanese and Korean letters, which take a whole em each. */
const WIDE: [number, number][] = [
  [0x1100, 0x11ff],
  [0x2e80, 0x9fff],
  [0xac00, 0xd7af],
  [0xff00, 0xffef],
];
/** Hebrew, Arabic, Devanagari and Thai, which set a little narrower than Latin capitals. */
const NARROW: [number, number][] = [
  [0x0590, 0x06ff],
  [0x0900, 0x097f],
  [0x0e00, 0x0e7f],
];

/** How wide a line sets, in ems. */
function ems(text: string): number {
  let n = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    n += within(cp, WIDE) ? 1.02 : within(cp, NARROW) ? 0.6 : ch === " " ? 0.3 : 0.68;
  }
  return n;
}
/** The size a line gets so it fits the cover's width. */
const fit = (text: string, base: number, width: number) => Math.min(base, width / Math.max(1, ems(text)));

/** The cover of a passport, 88 by 125 like the real booklet. */
export function PassportCover({ iso, countryName, className = "", style }: { iso?: string | null; countryName?: string | null; className?: string; style?: CSSProperties }) {
  const look = passportLook(iso, countryName);
  const sheen = `sheen${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const label = countryName ? `${countryName} passport` : "A passport";
  const W = 88;
  const inner = 70;
  // The title sits in the top third, the globe in the middle, the word for passport under it.
  const titleSize = look.title.map((t) => fit(t, look.title.length > 2 ? 6 : 7.2, inner));
  const wordSize = look.word.map((t) => fit(t, look.word.length > 2 ? 5.6 : 6.6, inner));
  let y = look.title.length > 2 ? 16 : 19;
  const titleY = titleSize.map((s) => {
    const at = y;
    y += s + 2.6;
    return at;
  });
  let wy = look.word.length > 2 ? 88 : 91;
  const wordY = wordSize.map((s) => {
    const at = wy;
    wy += s + 2.6;
    return at;
  });
  return (
    <svg viewBox="0 0 88 125" className={`block h-auto ${className}`} style={style} role="img" aria-label={label} data-passport={iso ?? ""}>
      <rect x="0.5" y="0.5" width="87" height="124" rx="5" fill={look.cover} />
      {/* The spine's fold and a soft light across the cover, so it reads as a booklet and not a swatch. */}
      <rect x="0.5" y="0.5" width="87" height="124" rx="5" fill={`url(#${sheen})`} />
      <path d="M5.5 3v119" stroke="#000" strokeOpacity="0.28" strokeWidth="1" />
      <path d="M6.6 3v119" stroke="#fff" strokeOpacity="0.07" strokeWidth="0.6" />
      <rect x="0.5" y="0.5" width="87" height="124" rx="5" fill="none" stroke="#fff" strokeOpacity="0.14" />
      <defs>
        <linearGradient id={sheen} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="0.13" />
          <stop offset="0.45" stopColor="#fff" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity="0.22" />
        </linearGradient>
      </defs>
      <g fill={look.foil} fontFamily={FONT} fontWeight={700} textAnchor="middle">
        {look.title.map((t, i) => (
          <text key={t} x={W / 2 + 2} y={titleY[i]} fontSize={titleSize[i]} letterSpacing={ems(t) * titleSize[i]! < inner - 8 ? 0.4 : 0}>
            {t}
          </text>
        ))}
        {look.word.map((t, i) => (
          <text key={t} x={W / 2 + 2} y={wordY[i]} fontSize={wordSize[i]} letterSpacing={ems(t) * wordSize[i]! < inner - 8 ? 0.5 : 0}>
            {t}
          </text>
        ))}
      </g>
      {/* A plain globe where a country's arms would be. */}
      <g fill="none" stroke={look.foil} strokeWidth="1.1" transform="translate(46 60)">
        <circle r="15" />
        <ellipse rx="6.2" ry="15" />
        <path d="M-15 0h30M-12.6-8h25.2M-12.6 8h25.2" />
      </g>
      {/* The mark of a passport with a chip: a bar through a circle. */}
      <g fill="none" stroke={look.foil} strokeWidth="1" transform="translate(46 114)">
        <rect x="-6" y="-3.6" width="12" height="7.2" rx="0.8" />
        <circle r="2" />
        <path d="M-6 0h4M2 0h4" />
      </g>
    </svg>
  );
}

/**
 * A visa page of that passport: pale paper with the fine wavy printing of a security page in the cover's colour.
 * The stamps go on top, as its children.
 */
export function PassportPage({ iso, countryName, page = 7, className = "", children }: { iso?: string | null; countryName?: string | null; page?: number; className?: string; children?: ReactNode }) {
  const look = passportLook(iso, countryName);
  const tint = `color-mix(in srgb, ${look.cover} 16%, transparent)`;
  const faint = `color-mix(in srgb, ${look.cover} 9%, transparent)`;
  return (
    <div
      className={`relative overflow-hidden rounded-[10px] bg-[#f7f3ea] text-[#0a0a0a] ${className}`}
      style={{
        backgroundImage: `repeating-radial-gradient(circle at 12% 120%, ${tint} 0 1px, transparent 1px 9px), repeating-radial-gradient(circle at 96% -30%, ${faint} 0 1px, transparent 1px 7px)`,
        boxShadow: "inset 0 0 0 1px rgb(0 0 0 / 0.08), inset 10px 0 14px -12px rgb(0 0 0 / 0.35)",
      }}
    >
      <div className="pointer-events-none absolute inset-x-3 top-1.5 flex items-center justify-between font-mono text-[8px] font-semibold uppercase tracking-[0.22em]" style={{ color: `color-mix(in srgb, ${look.cover} 62%, #8a8478)` }}>
        <span>Visas</span>
        <span className="truncate pl-2">{countryName ?? "Your passport"}</span>
      </div>
      <div className="pointer-events-none absolute bottom-1 right-3 font-mono text-[8px] font-semibold tabular-nums" style={{ color: `color-mix(in srgb, ${look.cover} 62%, #8a8478)` }}>
        {page}
      </div>
      {children}
    </div>
  );
}
