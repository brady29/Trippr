"use client";

import type { City, TownResult } from "@gadaboo/contracts";
import { useCallback, useState } from "react";
import { api } from "@/lib/api";

/**
 * "Not in the list? Look it up": towns and villages too small for Gadaboo's
 * city list, found by name on OpenStreetMap when someone asks (never as they
 * type), and added as a city when picked.
 */
export function useTownLookup() {
  const [state, setState] = useState<{ q: string; status: "idle" | "loading" | "done" | "error"; towns: TownResult[]; adding: string | null }>({
    q: "",
    status: "idle",
    towns: [],
    adding: null,
  });
  const search = useCallback(async (q: string) => {
    setState({ q, status: "loading", towns: [], adding: null });
    try {
      const towns = await api<TownResult[]>(`/cities/towns?q=${encodeURIComponent(q)}`);
      setState({ q, status: "done", towns, adding: null });
    } catch {
      setState({ q, status: "error", towns: [], adding: null });
    }
  }, []);
  const add = useCallback(async (town: TownResult): Promise<City | null> => {
    setState((s) => ({ ...s, adding: town.osmId ?? town.name }));
    try {
      return await api<City>("/cities", {
        method: "POST",
        body: { name: town.name, lat: town.lat, lon: town.lon, countryIso: town.countryIso, population: town.population, osmId: town.osmId },
      });
    } catch {
      setState((s) => ({ ...s, status: "error", adding: null }));
      return null;
    }
  }, []);
  const reset = useCallback(() => setState((s) => (s.status === "idle" ? s : { q: "", status: "idle", towns: [], adding: null })), []);
  return { ...state, search, add, reset };
}

type Lookup = ReturnType<typeof useTownLookup>;

/** The rows at the foot of the city list: the button, then what OpenStreetMap found. */
export function TownRows({ q, lookup, onPick }: { q: string; lookup: Lookup; onPick: (city: City) => void }) {
  const asked = lookup.q === q && lookup.status !== "idle";
  const keep = (e: React.MouseEvent) => e.preventDefault();
  return (
    <li className="border-t border-line" data-testid="town-lookup">
      {!asked ? (
        <button type="button" className="w-full px-3 py-2 text-left text-sm text-sky hover:bg-paper" onMouseDown={keep} onClick={() => void lookup.search(q)}>
          Not listed? Look up &ldquo;{q}&rdquo; on OpenStreetMap
        </button>
      ) : lookup.status === "loading" ? (
        <p className="px-3 py-2 text-sm text-ink-soft">Looking up &ldquo;{q}&rdquo;…</p>
      ) : lookup.status === "error" ? (
        <p className="px-3 py-2 text-sm text-err">I couldn&apos;t look that up. Try again in a moment.</p>
      ) : lookup.towns.length === 0 ? (
        <p className="px-3 py-2 text-sm text-ink-soft">No town called &ldquo;{q}&rdquo; on OpenStreetMap. Check the spelling, or pick the nearest city.</p>
      ) : (
        <ul>
          {lookup.towns.map((t) => (
            <li key={t.osmId ?? `${t.name}-${t.lat}`}>
              <button
                type="button"
                className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-paper disabled:opacity-60"
                onMouseDown={keep}
                disabled={lookup.adding !== null}
                onClick={async () => {
                  const city = await lookup.add(t);
                  if (city) onPick(city);
                }}
              >
                <span className="w-10 font-mono text-[10px] uppercase text-ink-faint">{t.cityCode ?? "new"}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{t.name}</span>
                  <span className="block truncate text-xs text-ink-faint">{[t.region, t.countryName ?? t.countryIso].filter(Boolean).join(", ")}</span>
                </span>
                {t.population ? <span className="shrink-0 text-xs text-ink-faint">{t.population.toLocaleString("en-CA")} people</span> : null}
              </button>
            </li>
          ))}
          <li className="px-3 pb-2 pt-1 text-[10px] text-ink-faint">Town data © OpenStreetMap contributors</li>
        </ul>
      )}
    </li>
  );
}
