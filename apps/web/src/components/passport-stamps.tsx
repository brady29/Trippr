"use client";

import { useId, type ReactNode } from "react";

/**
 * Passport stamps for the welcome page's sample trip, one for each country it lands in, drawn after the shape,
 * wording, languages and ink of that country's own entry (or, for Japan, exit) stamp. They are illustrations: no
 * official seal or emblem is copied, and the dates belong to the sample trip. Each is pressed slightly unevenly: an
 * SVG filter roughens the edges and lets a few blotches of the page show through, the way a rubber stamp lands.
 */

/** Rough edges and patchy ink. The seed makes each stamp land differently. */
function Ink({ id, seed }: { id: string; seed: number }) {
  return (
    <filter id={id} x="-6%" y="-6%" width="112%" height="112%">
      <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed={seed} result="grain" />
      <feDisplacementMap in="SourceGraphic" in2="grain" scale="1.1" xChannelSelector="R" yChannelSelector="G" result="rough" />
      <feTurbulence type="fractalNoise" baseFrequency="0.07" numOctaves="2" seed={seed + 7} result="blot" />
      <feColorMatrix in="blot" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -2.4 2.25" result="press" />
      <feComposite in="rough" in2="press" operator="in" />
    </filter>
  );
}

type Draw = (ids: { path: string; path2: string }) => ReactNode;

function Stamp({ viewBox, seed, ink, label, children }: { viewBox: string; seed: number; ink: string; label: string; children: Draw }) {
  const raw = useId().replace(/[^a-zA-Z0-9]/g, "");
  const ids = { ink: `ink${raw}`, path: `p${raw}`, path2: `q${raw}` };
  return (
    <svg viewBox={viewBox} className="block h-auto w-full overflow-visible" role="img" aria-label={label}>
      <defs>
        <Ink id={ids.ink} seed={seed} />
      </defs>
      <g filter={`url(#${ids.ink})`} fill="none" stroke={ink} style={{ color: ink }}>
        {children(ids)}
      </g>
    </svg>
  );
}

const MONO = "var(--font-chivo-mono), ui-monospace, monospace";
const SANS = "var(--font-public-sans), ui-sans-serif, sans-serif";
const CJK = '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Hiragino Sans", sans-serif';
const ARABIC = '"Segoe UI", "Geeza Pro", "Noto Sans Arabic", sans-serif';
const HAND = '"Segoe Print", "Bradley Hand", "Comic Sans MS", cursive';

/** Text in the stamp's ink. */
function T({
  x,
  y,
  size,
  children,
  font = SANS,
  weight = 600,
  anchor = "middle",
  spacing = 0,
}: {
  x: number;
  y: number;
  size: number;
  children: ReactNode;
  font?: string;
  weight?: number;
  anchor?: "start" | "middle" | "end";
  spacing?: number;
}) {
  return (
    <text x={x} y={y} fill="currentColor" stroke="none" fontFamily={font} fontSize={size} fontWeight={weight} textAnchor={anchor} letterSpacing={spacing}>
      {children}
    </text>
  );
}

/** A small plane in profile, pointing right, about 22 wide. */
const PLANE = "M21 7.2c0-.9-.8-1.5-1.7-1.5H14L8.6 0H6.2l2.9 5.7H4.2L2.4 3.4H.6l1.2 3.8L.6 11h1.8l1.8-2.3h4.9L6.2 14.4h2.4L14 8.7h5.3c.9 0 1.7-.6 1.7-1.5z";

/** Japan, leaving from Narita: a red departure stamp, 出国 beside DEPARTED, the airport and a plane underneath. */
function JapanStamp() {
  return (
    <Stamp viewBox="0 0 180 112" seed={3} ink="#c4262e" label="Japan departure stamp, Narita, 14 March 2027">
      {() => (
        <>
          <rect x="2" y="2" width="176" height="108" rx="10" strokeWidth="3" />
          <path d="M2 36h176M2 82h176" strokeWidth="1.5" />
          <T x={46} y={28} size={21} font={CJK} weight={700}>
            出国
          </T>
          <T x={128} y={26} size={14} weight={700} spacing={2.5}>
            DEPARTED
          </T>
          <T x={90} y={67} size={19} font={MONO} weight={600} spacing={1.5}>
            14 MAR. 2027
          </T>
          <path d={PLANE} transform="translate(14 88) scale(0.85)" fill="currentColor" stroke="none" />
          <T x={104} y={102} size={13} weight={700} spacing={2}>
            NARITA (2)
          </T>
        </>
      )}
    </Stamp>
  );
}

/** China, landing at Beijing Capital: 入境 stacked down the side, the inspection's name in both scripts, the date. */
function ChinaStamp() {
  return (
    <Stamp viewBox="0 0 196 112" seed={11} ink="#2e7d4f" label="China entry stamp, Beijing Capital Airport, 14 March 2027">
      {() => (
        <>
          <rect x="2" y="2" width="192" height="108" rx="6" strokeWidth="3" />
          <path d="M48 2v108" strokeWidth="1.5" />
          <T x={25} y={42} size={22} font={CJK} weight={700}>
            入
          </T>
          <T x={25} y={70} size={22} font={CJK} weight={700}>
            境
          </T>
          <path d="M12 92h22m-7-6 7 6-7 6" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
          <T x={121} y={26} size={17} font={CJK} weight={700} spacing={3}>
            中国边检
          </T>
          <T x={121} y={40} size={6.6} weight={600} spacing={0.2}>
            CHINA IMMIGRATION INSPECTION
          </T>
          <T x={121} y={68} size={19} font={MONO} weight={600} spacing={1}>
            2027.03.14
          </T>
          <T x={121} y={92} size={13} font={CJK} weight={700} spacing={1.5}>
            北京首都机场
          </T>
          <T x={121} y={104} size={8} weight={600} spacing={1.5}>
            BEIJING · ENTRY · 0417
          </T>
        </>
      )}
    </Stamp>
  );
}

/** Singapore, landing at Changi: the visit pass stamp, a date and how many days are allowed. */
function SingaporeStamp() {
  return (
    <Stamp viewBox="0 0 180 116" seed={23} ink="#1f5fbf" label="Singapore entry stamp, Changi Airport, 19 March 2027, 30 day visit pass">
      {() => (
        <>
          <rect x="2" y="2" width="176" height="112" rx="4" strokeWidth="3" />
          <rect x="8" y="8" width="164" height="100" rx="2" strokeWidth="1" />
          <T x={90} y={24} size={7.5} weight={600} spacing={1.4}>
            IMMIGRATION &amp; CHECKPOINTS
          </T>
          <T x={90} y={44} size={18} weight={700} spacing={3}>
            SINGAPORE
          </T>
          <T x={90} y={58} size={9} weight={600} spacing={1.6}>
            CHANGI AIRPORT T3
          </T>
          <T x={90} y={80} size={16} font={MONO} weight={600} spacing={1}>
            19 MAR 2027
          </T>
          <path d="M20 88h140" strokeWidth="1" />
          <T x={90} y={101} size={8.5} weight={700} spacing={1}>
            SOCIAL VISIT PASS · 30 DAYS
          </T>
        </>
      )}
    </Stamp>
  );
}

/** The UAE, landing at Dubai: Arabic over English, the arrival mark and the date. */
function UaeStamp() {
  return (
    <Stamp viewBox="0 0 180 116" seed={37} ink="#0e7490" label="United Arab Emirates entry stamp, Dubai International Airport, 23 March 2027">
      {() => (
        <>
          <rect x="2" y="2" width="176" height="112" rx="14" strokeWidth="3" />
          <rect x="9" y="9" width="162" height="98" rx="9" strokeWidth="1.2" />
          <T x={90} y={32} size={15} font={ARABIC} weight={700}>
            مطار دبي الدولي
          </T>
          <T x={90} y={46} size={8.5} weight={700} spacing={1.4}>
            DUBAI INT&apos;L AIRPORT
          </T>
          <T x={90} y={72} size={17} font={MONO} weight={600} spacing={1}>
            23/03/2027
          </T>
          <T x={52} y={96} size={11} weight={700} spacing={2}>
            ARRIVAL
          </T>
          <T x={128} y={97} size={14} font={ARABIC} weight={700}>
            وصول
          </T>
          <path d="M90 86v14" strokeWidth="1.2" />
        </>
      )}
    </Stamp>
  );
}

/** Italy, landing at Fiumicino: the Schengen entry stamp, a ring of stars round the country's letter and a plane. */
function ItalyStamp() {
  const stars = Array.from({ length: 12 }, (_, i) => {
    const a = (Math.PI / 6) * i - Math.PI / 2;
    // Rounded: the server and the browser can differ in the last digits of sin and cos, which broke hydration.
    const at = (v: number) => Math.round(v * 100) / 100;
    return [at(32 + 17 * Math.cos(a)), at(32 + 17 * Math.sin(a))] as const;
  });
  return (
    <Stamp viewBox="0 0 170 116" seed={41} ink="#1d3c8f" label="Italy Schengen entry stamp, Fiumicino, 26 March 2027">
      {() => (
        <>
          <rect x="2" y="2" width="166" height="112" rx="2" strokeWidth="3" />
          {stars.map(([x, y], i) => (
            <circle key={i} cx={x} cy={y} r="2" fill="currentColor" stroke="none" />
          ))}
          <T x={32} y={39} size={19} weight={700}>
            I
          </T>
          <path d={PLANE} transform="translate(124 22) scale(1.25)" fill="currentColor" stroke="none" />
          <T x={85} y={78} size={21} font={MONO} weight={600} spacing={1.5}>
            26.03.27
          </T>
          <T x={14} y={104} size={12} weight={700} spacing={1.5} anchor="start">
            FIUMICINO
          </T>
          <T x={156} y={104} size={12} font={MONO} weight={600} anchor="end">
            021
          </T>
        </>
      )}
    </Stamp>
  );
}

/** The UK, landing at Heathrow: a crown over the old leave-to-enter wording, the date and the terminal. */
function UkStamp() {
  return (
    <Stamp viewBox="0 0 176 124" seed={53} ink="#2b2f3a" label="United Kingdom entry stamp, Heathrow, 31 March 2027, leave to enter for six months">
      {() => (
        <>
          <rect x="2" y="2" width="172" height="120" rx="3" strokeWidth="3" />
          <path d="M74 26l-4-14 9 7 9-11 9 11 9-7-4 14z" fill="currentColor" stroke="none" />
          <path d="M74 29h28" strokeWidth="2.5" />
          <T x={88} y={46} size={10.5} weight={700}>
            Leave to enter for six months.
          </T>
          <T x={88} y={58} size={6.1} weight={500}>
            Employment and recourse to public funds prohibited.
          </T>
          <T x={88} y={84} size={17} font={MONO} weight={600} spacing={1}>
            31 MAR 2027
          </T>
          <T x={14} y={110} size={11.5} weight={700} spacing={1.5} anchor="start">
            HEATHROW (4)
          </T>
          <T x={162} y={110} size={11} font={MONO} weight={600} anchor="end">
            8304
          </T>
        </>
      )}
    </Stamp>
  );
}

/** The US, landing at JFK: the admission stamp, with the class of visit and the date allowed until in pen. */
function UsStamp() {
  return (
    <Stamp viewBox="0 0 200 120" seed={61} ink="#a3263c" label="United States admission stamp, New York JFK, 4 April 2027, class B-2">
      {() => (
        <>
          <rect x="2" y="2" width="196" height="116" rx="4" strokeWidth="3" />
          <circle cx="34" cy="40" r="22" strokeWidth="2" />
          <circle cx="34" cy="40" r="17" strokeWidth="1" />
          <path d="M34 28l3.5 8h8.5l-7 5 2.7 8.5-7.7-5.2-7.7 5.2 2.7-8.5-7-5h8.5z" fill="currentColor" stroke="none" />
          <T x={128} y={20} size={5.6} weight={600} spacing={0.2}>
            DEPARTMENT OF HOMELAND SECURITY
          </T>
          <T x={128} y={29} size={5.6} weight={600} spacing={0.2}>
            U.S. CUSTOMS AND BORDER PROTECTION
          </T>
          <T x={124} y={54} size={20} weight={800} spacing={3}>
            ADMITTED
          </T>
          <T x={124} y={74} size={14} font={MONO} weight={600} spacing={1}>
            APR 04 2027
          </T>
          <T x={34} y={82} size={11} font={MONO} weight={600}>
            JFK
          </T>
          <T x={34} y={94} size={9} font={MONO} weight={600}>
            3417
          </T>
          <T x={58} y={106} size={8} weight={700} spacing={1} anchor="start">
            CLASS
          </T>
          <T x={92} y={107} size={12} font={HAND} weight={400} anchor="start">
            B2
          </T>
          <T x={116} y={106} size={8} weight={700} spacing={1} anchor="start">
            UNTIL
          </T>
          <T x={145} y={107} size={9} font={HAND} weight={400} anchor="start">
            10/03/27
          </T>
          <path d="M89 110h22M142 110h50" strokeWidth="1" />
        </>
      )}
    </Stamp>
  );
}

/** Mexico, landing at Mexico City: a round stamp, the migration institute round the top and the airport round the foot. */
function MexicoStamp() {
  return (
    <Stamp viewBox="0 0 150 150" seed={71} ink="#6b2fa0" label="Mexico entry stamp, Mexico City International Airport, 9 April 2027, 180 days">
      {({ path, path2 }) => (
        <>
          <circle cx="75" cy="75" r="72" strokeWidth="3" />
          <circle cx="75" cy="75" r="47" strokeWidth="1.5" />
          <path id={path} d="M19 75a56 56 0 0 1 112 0" stroke="none" />
          <path id={path2} d="M13 75a62 62 0 0 0 124 0" stroke="none" />
          <text fill="currentColor" stroke="none" fontFamily={SANS} fontSize="7.4" fontWeight="700" letterSpacing="0.5">
            <textPath href={`#${path}`} startOffset="50%" textAnchor="middle">
              INSTITUTO NACIONAL DE MIGRACIÓN
            </textPath>
          </text>
          <text fill="currentColor" stroke="none" fontFamily={SANS} fontSize="8.5" fontWeight="700" letterSpacing="1.4">
            <textPath href={`#${path2}`} startOffset="50%" textAnchor="middle">
              AICM · CIUDAD DE MÉXICO
            </textPath>
          </text>
          <T x={75} y={62} size={12} weight={800} spacing={1.5}>
            ADMITIDO
          </T>
          <T x={75} y={82} size={13} font={MONO} weight={600}>
            09 ABR 2027
          </T>
          <T x={75} y={99} size={10} weight={700} spacing={1.5}>
            180 DÍAS
          </T>
        </>
      )}
    </Stamp>
  );
}

/** The stamp for each stop of the sample trip, by the stop's code. */
export const STAMPS: Record<string, { stamp: ReactNode }> = {
  TYO: { stamp: <JapanStamp /> },
  BJS: { stamp: <ChinaStamp /> },
  SIN: { stamp: <SingaporeStamp /> },
  DXB: { stamp: <UaeStamp /> },
  ROM: { stamp: <ItalyStamp /> },
  LON: { stamp: <UkStamp /> },
  NYC: { stamp: <UsStamp /> },
  MEX: { stamp: <MexicoStamp /> },
};
