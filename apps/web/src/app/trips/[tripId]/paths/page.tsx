"use client";

import type { City, PathLeg } from "@trippr/contracts";
import { shortDate } from "@trippr/rules";
import { useParams } from "next/navigation";
import { Fragment, useEffect, useState } from "react";
import { CityField } from "@/components/city-field";
import { ModeIcon } from "@/components/icons";
import { BoardHeader, RequireAuth } from "@/components/shell";
import { Button, ErrorNote, Label, Select, Spinner } from "@/components/ui";
import { usePath, useRoute, useTrip } from "@/lib/queries";

const fmt = (minutes: number | null | undefined) =>
  minutes == null ? "time unknown" : minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60 ? `${minutes % 60} min` : ""}`.trim() : `${minutes} min`;

const MODE_WORD: Record<string, string> = { flight: "Flight", hsr: "High-speed train", train: "Train", road: "Road", boat: "Boat", maglev: "Maglev" };

/** Where a link's time and price came from, in words: an estimate says so. */
function sourceText(leg: PathLeg): string | null {
  const when = leg.asOf && /^\d{4}-\d{2}-\d{2}/.test(leg.asOf) ? `, ${shortDate(leg.asOf.slice(0, 10))} ${leg.asOf.slice(0, 4)}` : "";
  if (!leg.source) return null;
  if (leg.source === "estimate") return `An estimate${when}`;
  if (leg.source === "planner research") return `Looked up by hand${when}`;
  return `${leg.source}${when}`;
}

type Query = { from: City; to: City; by: string; railOnly: boolean };

/**
 * "Is there a train at all?": the fastest, cheapest or simplest way between two cities over the train and flight
 * links Trippr has on file. The cities are searched by name; nobody has to know that Xi'an is SIA.
 */
function Paths({ tripId }: { tripId: string }) {
  const trip = useTrip(tripId);
  const current = trip.data?.routes.find((r) => r.isCurrent) ?? trip.data?.routes[0];
  const route = useRoute(current?.id ?? "");
  const stops = route.data?.stops ?? [];

  const [from, setFrom] = useState<City | null>(null);
  const [to, setTo] = useState<City | null>(null);
  const [touched, setTouched] = useState(false);
  const [by, setBy] = useState("minutes");
  const [railOnly, setRailOnly] = useState(false);
  const [query, setQuery] = useState<Query | null>(null);
  const path = usePath(query ? { from: query.from.code, to: query.to.code, by: query.by, railOnly: query.railOnly } : null);

  // Start with the route's two ends, so the page shows something useful before anyone types.
  const first = stops[0]?.city;
  const last = stops.at(-1)?.city;
  useEffect(() => {
    if (touched || !first || !last || first.code === last.code) return;
    setFrom((f) => f ?? { ...first, countryIso: stops[0]!.country.iso, countryName: stops[0]!.country.name });
    setTo((t) => t ?? { ...last, countryIso: stops.at(-1)!.country.iso, countryName: stops.at(-1)!.country.name });
    // Only the route arriving should fill these in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first?.code, last?.code, touched]);

  const names = new Map<string, string>([...(path.data?.cities ?? []).map((c) => [c.code, c.name] as const), ...stops.map((s) => [s.city.code, s.city.name] as const)]);
  const nameOf = (code: string) => names.get(code) ?? code;
  const same = Boolean(from && to && from.code === to.code);

  return (
    <>
      <BoardHeader eyebrow={`${trip.data?.trip.name ?? "Trip"} · trains and flights on file`} title="Find a path" doc={["Find a path", trip.data?.trip.name]} width="max-w-3xl" />
      <main className="mx-auto max-w-3xl space-y-5 px-4 py-5 sm:px-6">
        <form
          className="space-y-3 rounded-2xl border border-line bg-card p-4 sm:p-5"
          aria-label="Find a way between two cities"
          onSubmit={(e) => {
            e.preventDefault();
            if (from && to && !same) setQuery({ from, to, by, railOnly });
          }}
        >
          <div className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
            <CityField
              id="path-from"
              label="From"
              value={from}
              onChange={(c) => {
                setTouched(true);
                setFrom(c);
              }}
              placeholder="A city, e.g. Chongqing"
            />
            <button
              type="button"
              onClick={() => {
                setTouched(true);
                setFrom(to);
                setTo(from);
              }}
              className="mb-0.5 grid h-9 w-9 place-self-center rounded-full border border-line bg-card text-ink-soft hover:border-ink-faint hover:text-ink sm:place-self-auto"
              aria-label="Swap from and to"
              title="Swap from and to"
            >
              ⇄
            </button>
            <CityField
              id="path-to"
              label="To"
              value={to}
              onChange={(c) => {
                setTouched(true);
                setTo(c);
              }}
              placeholder="A city, e.g. Hong Kong"
            />
          </div>
          <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
            <div>
              <Label htmlFor="path-by">Look for</Label>
              <Select id="path-by" value={by} onChange={(e) => setBy(e.target.value)}>
                <option value="minutes">The fastest way</option>
                <option value="costCad">The cheapest way</option>
                <option value="hops">The fewest changes</option>
              </Select>
            </div>
            <label className="flex h-10 cursor-pointer items-center gap-2 text-sm">
              <input type="checkbox" checked={railOnly} onChange={(e) => setRailOnly(e.target.checked)} className="h-5 w-5 accent-accent" />
              By train only
            </label>
            <Button type="submit" variant="primary" disabled={!from || !to || same} className="ml-auto">
              Find a way
            </Button>
          </div>
          {same ? <p className="text-xs text-warn">Pick two different cities.</p> : null}
          <p className="text-xs text-ink-faint">
            This searches the train and flight links Trippr has on file (mostly East and South-East Asia so far), not every timetable. For any pair of
            cities, &ldquo;Best way here&rdquo; on a stop compares the ways to travel.
          </p>
        </form>

        {path.isFetching ? <Spinner label="Searching the links" /> : null}
        {path.error ? <ErrorNote error={path.error} /> : null}
        {query && path.data && !path.data.found ? (
          <div className="rounded-2xl border border-dashed border-line bg-card px-4 py-6 text-center" data-testid="path-none">
            <p className="font-medium">
              No {path.data.railOnly ? "train-only " : ""}way from {query.from.name} to {query.to.name} in the links on file
            </p>
            <p className="mt-1 text-sm text-ink-soft">
              {path.data.railOnly ? "Try again without “By train only”. " : ""}
              That means Trippr has no stored link for it, not that you can&apos;t get there.
            </p>
          </div>
        ) : null}
        {query && path.data?.found ? (
          <section className="ticket overflow-hidden" aria-label={`The way from ${query.from.name} to ${query.to.name}`} data-testid="path-result">
            <div className="flex flex-wrap items-center justify-between gap-3 bg-board px-4 py-3 text-amber-soft sm:px-5">
              <div className="min-w-0 text-base font-semibold text-amber">
                {query.from.name} <span aria-hidden className="text-amber-soft/70">→</span> {query.to.name}
              </div>
              <dl className="flex gap-5 font-mono text-xs">
                <div>
                  <dt className="text-[10px] uppercase tracking-[0.16em] text-amber-soft/70">Time</dt>
                  <dd className="text-amber">{path.data.totalMinutes != null ? fmt(path.data.totalMinutes) : "unknown"}</dd>
                </div>
                <div>
                  <dt className="text-[10px] uppercase tracking-[0.16em] text-amber-soft/70">Cost</dt>
                  <dd className="text-amber">{path.data.totalCostCad != null ? `$${path.data.totalCostCad} CAD` : "unknown"}</dd>
                </div>
                <div>
                  <dt className="text-[10px] uppercase tracking-[0.16em] text-amber-soft/70">Changes</dt>
                  <dd className="text-amber">{Math.max(0, path.data.legs.length - 1)}</dd>
                </div>
              </dl>
            </div>
            {/* The journey, top to bottom: a stop, the leg out of it, the next stop. */}
            <ol className="px-4 py-4 sm:px-5">
              {path.data.legs.map((leg, i) => (
                <Fragment key={i}>
                  {i === 0 ? <Station code={leg.from} name={nameOf(leg.from)} /> : null}
                  <li className="ml-[13px] flex flex-wrap items-center gap-x-3 gap-y-1 border-l-2 border-dashed border-line py-3 pl-5 text-sm">
                    <ModeIcon mode={leg.mode === "maglev" ? "train" : leg.mode} className={`h-4 w-4 shrink-0 ${leg.mode === "flight" ? "text-sky" : "text-rail"}`} />
                    <span>{MODE_WORD[leg.mode] ?? leg.mode}</span>
                    <span className="font-mono text-xs text-ink-soft">
                      {fmt(leg.minutes)}
                      {leg.costCad != null ? ` · $${leg.costCad}` : ""}
                    </span>
                    {sourceText(leg) ? <span className="ml-auto text-[11px] text-ink-faint">{sourceText(leg)}</span> : null}
                  </li>
                  <Station code={leg.to} name={nameOf(leg.to)} />
                </Fragment>
              ))}
            </ol>
            <p className="border-t border-line px-4 py-2.5 text-xs text-ink-faint sm:px-5">
              Times and prices (CAD per person) come from the links on file. Check them with the operator before booking, estimates most of all.
            </p>
          </section>
        ) : null}
      </main>
    </>
  );
}

function Station({ code, name }: { code: string; name: string }) {
  return (
    <li className="flex items-center gap-3">
      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full border-2 border-ink bg-card">
        <span className="h-2 w-2 rounded-full bg-ink" />
      </span>
      <span className="text-sm font-semibold">{name}</span>
      {name !== code ? <span className="font-mono text-xs text-ink-faint">{code}</span> : null}
    </li>
  );
}

export default function PathsPage() {
  const { tripId } = useParams<{ tripId: string }>();
  return (
    <RequireAuth>
      <Paths tripId={tripId} />
    </RequireAuth>
  );
}
