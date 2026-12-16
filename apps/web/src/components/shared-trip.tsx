import type { PublicShare, PublicShareStop } from "@gadaboo/contracts";
import { NightMap } from "./night-map";
import { Photo } from "./photo";
import { planWhen, roughDollars, stopDays, stripTones } from "@/lib/share-format";

/**
 * The read-only parts of a shared trip's page (/t/<slug>, feature 13), drawn on the server from the public view.
 * Only what the API's allow-listed model sends is here: no bookings, prices paid, notes or ids.
 */

const MODE_WORD: Record<string, string> = { flight: "Fly", hsr: "High-speed train", train: "Train", road: "Road", boat: "Boat" };

/** The route as one strip, a stop's width by its nights, coloured by country. */
export function SharedStrip({ share }: { share: PublicShare }) {
  const tones = stripTones(share.stops.map((s) => s.city.countryIso));
  return (
    <div className="flex h-12 w-full overflow-hidden rounded-xl border border-line" role="list" aria-label="The route, stop by stop" data-testid="share-strip">
      {share.stops.map((s) => (
        <div
          key={s.order}
          role="listitem"
          className="flex min-w-0 flex-col justify-center border-r border-white/30 px-1.5 text-white last:border-r-0"
          style={{ flexGrow: Math.max(1, s.nights), flexBasis: 0, background: tones.get(s.city.countryIso) }}
          title={`${s.city.name}: ${s.nights} night${s.nights === 1 ? "" : "s"}`}
        >
          <span className="truncate font-mono text-xs font-semibold">{s.city.code}</span>
          <span className="truncate text-[10px] opacity-85">{s.nights}n</span>
        </div>
      ))}
    </div>
  );
}

export function SharedMap({ share }: { share: PublicShare }) {
  const stops = share.stops.map((s) => ({ code: s.city.code, name: s.city.name, lat: s.city.lat, lon: s.city.lon, mode: s.arriveMode }));
  return <NightMap stops={stops} className="h-64 rounded-2xl sm:h-80" label={`Map of ${share.title}`} />;
}

export function SharedFacts({ share }: { share: PublicShare }) {
  return (
    <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4" data-testid="share-facts">
      <div className="ticket px-3 py-2.5">
        <dt className="font-mono text-[10px] uppercase tracking-[0.18em] text-ink-faint">Days</dt>
        <dd className="text-lg font-semibold">{share.days}</dd>
      </div>
      <div className="ticket px-3 py-2.5">
        <dt className="font-mono text-[10px] uppercase tracking-[0.18em] text-ink-faint">Cities</dt>
        <dd className="text-lg font-semibold">{share.cityCount}</dd>
      </div>
      <div className="ticket px-3 py-2.5">
        <dt className="font-mono text-[10px] uppercase tracking-[0.18em] text-ink-faint">Countries</dt>
        <dd className="truncate text-lg font-semibold" title={share.countries.map((c) => c.name).join(", ")}>
          {share.countries.length}
        </dd>
      </div>
      <div className="ticket px-3 py-2.5">
        <dt className="font-mono text-[10px] uppercase tracking-[0.18em] text-ink-faint">Rough cost</dt>
        <dd className="text-lg font-semibold" data-testid="share-estimate">
          {roughDollars(share.estimate.perPersonCad)}
          <span className="block text-[11px] font-normal text-ink-soft">per person, before flights from home</span>
        </dd>
      </div>
    </dl>
  );
}

function SharedStop({ stop, first }: { stop: PublicShareStop; first: boolean }) {
  return (
    <li className="ticket overflow-hidden" data-testid="share-stop">
      <Photo cover={stop.city.cover} aspect="3/1" alt={stop.city.name} sizes="(min-width: 896px) 860px, 100vw" eager={first}>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-board/90 to-transparent px-4 pb-2.5 pt-10">
          <div className="text-xl font-semibold text-white">{stop.city.name}</div>
          <div className="font-mono text-[11px] text-amber-soft/90">
            {stop.city.countryName} · {stop.nights} night{stop.nights === 1 ? "" : "s"} · {stopDays(stop)}
          </div>
        </div>
      </Photo>
      <div className="space-y-2 px-4 py-3">
        <p className="text-xs text-ink-faint">{first ? "Start here" : `${MODE_WORD[stop.arriveMode] ?? "Travel"} from the stop before`}</p>
        {stop.planned.length ? (
          <ul className="grid gap-2 sm:grid-cols-2">
            {stop.planned.map((p, i) => (
              <li key={i} className="flex items-center gap-2.5">
                <div className="h-11 w-11 shrink-0 overflow-hidden rounded-lg">
                  <Photo cover={p.cover} aspect="fill" credit={false} sizes="44px" />
                </div>
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium">{p.title}</div>
                  {planWhen(p) ? <div className="font-mono text-[11px] text-ink-soft">{planWhen(p)}</div> : null}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-ink-soft">Nothing planned here yet: time to wander.</p>
        )}
      </div>
    </li>
  );
}

export function SharedStops({ share }: { share: PublicShare }) {
  return (
    <ol className="space-y-3" aria-label="Stops">
      {share.stops.map((s, i) => (
        <SharedStop key={s.order} stop={s} first={i === 0} />
      ))}
    </ol>
  );
}
