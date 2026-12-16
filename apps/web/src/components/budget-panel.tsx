"use client";

import type { RouteView } from "@gadaboo/contracts";
import { ESTIMATE_CATEGORIES, ESTIMATE_LABEL, PRICE_LEVELS_SOURCE, STYLE_LABELS, STYLE_MAX_FOR, STYLE_MIN, listNames, type BudgetStyle, type StyleKey, type TripEstimate } from "@gadaboo/rules";
import { FlightLines } from "./flight-prices";
import { Panel } from "./ui";

export const cad = (n: number) =>
  n.toLocaleString("en-CA", { style: "currency", currency: "CAD", maximumFractionDigits: 0 });

/** "for both" or "for all 5": how a group total is introduced. */
export const forGroup = (people: number) => (people === 2 ? "for both" : `for all ${people}`);

/** A rough figure reads better rounded: to the nearest $50 from $1,000 up, the nearest $10 below. */
export const roughCad = (n: number) => cad(n >= 1000 ? Math.round(n / 50) * 50 : Math.round(n / 10) * 10);

const SLIDERS: { key: StyleKey; label: string }[] = [
  { key: "flight", label: "Flights" },
  { key: "stay", label: "Where you sleep" },
  { key: "food", label: "What you eat" },
  { key: "activities", label: "What you do" },
];

/**
 * What the whole trip will roughly cost, per person and for the group: what is booked or entered, plus a
 * modelled figure for the rest, at the comfort level the sliders set (flight cabin, stays, food, activities). The owner's sliders are saved for
 * everyone; anyone else can move them to see what a different style would cost.
 */
export function BudgetPanel({
  view,
  estimate,
  style,
  onStyle,
  saves,
}: {
  view: RouteView;
  estimate: TripEstimate;
  style: BudgetStyle;
  onStyle: (style: BudgetStyle) => void;
  /** The viewer's slider changes are saved to the trip (the owner). */
  saves: boolean;
}) {
  const people = estimate.travellers;
  const nights = view.checks.totalNights;
  const modelled = estimate.perPerson.total - estimate.known.total;
  return (
    <Panel title="What the trip will cost">
      <div data-testid="trip-estimate">
        <p className="text-sm text-ink-soft">About</p>
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-mono text-3xl font-semibold" data-testid="budget-per-person">
            {roughCad(estimate.perPerson.total)}
          </span>
          <span className="text-sm text-ink-soft">per person</span>
        </p>
        <p className="mt-0.5 text-xs text-ink-soft" data-testid="estimate-range">
          Likely {roughCad(estimate.low)} to {roughCad(estimate.high)}
          {people > 1 ? (
            <>
              {" "}
              · about <span className="font-mono text-ink">{roughCad(estimate.group.total)}</span> {forGroup(people)}
            </>
          ) : null}
          {nights > 0 ? ` · ${cad(estimate.perPerson.total / nights)} a night` : ""}
        </p>
      </div>

      <div className="mt-4 space-y-3 border-t border-line pt-3">
        {SLIDERS.map(({ key, label }) => {
          const level = Math.round(style[key]);
          return (
            <div key={key}>
              <div className="flex items-baseline justify-between gap-2 text-xs">
                <label htmlFor={`style-${key}`} className="font-medium">
                  {label}
                </label>
                <span className="text-ink-soft" data-testid={`style-${key}-label`}>
                  {STYLE_LABELS[key][level - 1]}
                </span>
              </div>
              <input
                id={`style-${key}`}
                type="range"
                min={STYLE_MIN}
                max={STYLE_MAX_FOR[key]}
                step={1}
                value={level}
                onChange={(e) => onStyle({ ...style, [key]: Number(e.target.value) })}
                aria-valuetext={STYLE_LABELS[key][level - 1]}
                className="mt-1 w-full accent-[var(--color-accent)]"
              />
            </div>
          );
        })}
        <p className="text-[11px] text-ink-faint">{saves ? "Your choice is saved for the whole group." : "Try a different style here; only the owner's choice is saved."}</p>
      </div>

      <table className="mt-3 w-full border-t border-line text-sm" data-testid="budget-table">
        <thead>
          <tr className="text-[10px] uppercase tracking-[0.15em] text-ink-faint">
            <th className="pb-1 pt-3 text-left font-medium" scope="col">
              <span className="sr-only">Kind of spending</span>
            </th>
            <th className="pb-1 pt-3 text-right font-medium" scope="col">
              Per person
            </th>
            <th className="pb-1 pt-3 text-right font-medium" scope="col">
              Booked or entered
            </th>
          </tr>
        </thead>
        <tbody>
          {ESTIMATE_CATEGORIES.map((c) => (
            <tr key={c}>
              <th scope="row" className="py-1 text-left font-normal text-ink-soft">
                {ESTIMATE_LABEL[c]}
              </th>
              <td className="py-1 text-right font-mono" data-testid={`estimate-${c}`}>
                {cad(estimate.perPerson[c])}
              </td>
              <td className={`py-1 text-right text-ink-soft ${estimate.known[c] > 0 ? "font-mono" : "text-xs"}`}>{estimate.known[c] > 0 ? cad(estimate.known[c]) : "none yet"}</td>
            </tr>
          ))}
          <tr className="border-t border-line">
            <th scope="row" className="pt-2 text-left font-semibold">
              Total
            </th>
            <td className="pt-2 text-right font-mono font-semibold">{cad(estimate.perPerson.total)}</td>
            <td className="pt-2 text-right font-mono text-ink-soft" data-testid="budget-known">
              {cad(estimate.known.total)}
            </td>
          </tr>
        </tbody>
      </table>

      {view.route.isCurrent ? <FlightLines tripId={view.trip.id} /> : null}

      <div className="mt-3 space-y-1 text-xs text-ink-soft">
        <p>
          {estimate.known.total > 0 ? `${cad(estimate.known.total)} of this is booked or entered. ` : ""}
          {view.stops.length === 0
            ? "Add stops to the route and I'll estimate the cost from each country's price level."
            : modelled > 0
              ? `${estimate.known.total > 0 ? `The other ${cad(modelled)} is` : "All of it is"} an estimate from each country's price level: a room shared by two, ${STYLE_LABELS.flight[Math.round(style.flight) - 1]?.toLowerCase() ?? "economy"} flights, and the styles above. A hotel you choose or a ticket price you enter replaces it. All amounts in Canadian dollars.`
              : "Every part of this is booked or entered."}
          {/* The big figure is rounded; the table isn't. Say so, or the two look like a mistake. */}
          {view.stops.length && roughCad(estimate.perPerson.total) !== cad(estimate.perPerson.total) ? ` The figure at the top is the total rounded to the nearest $${estimate.perPerson.total >= 1000 ? 50 : 10}.` : ""}
        </p>
        {estimate.notIncluded.length ? (
          <p className="rounded-lg bg-warn/10 px-2 py-1.5 text-warn" data-testid="estimate-not-included">
            Not included yet: {estimate.notIncluded.map((n) => (n === "from_home" ? "getting to the first stop from home" : "the way home")).join(" and ")}. {view.trip.homeLat == null ? "Pick where you fly from on the trip home, or add" : "Add"} those tickets (even without a price) and I&apos;ll estimate them too.
          </p>
        ) : null}
        {estimate.assumedCountries.length ? <p>There&apos;s no published price level for {estimate.assumedCountries.join(", ")}, so I&apos;ve used a nearby figure.</p> : null}
        {estimate.stayAdjustedCities?.length ? (
          <p data-testid="estimate-city-stays">
            Stays in {listNames(estimate.stayAdjustedCities.map((code) => view.stops.find((s) => s.city.code === code)?.city.name ?? code))} are priced for the city: hotels there cost
            more or less than the country&apos;s average.
          </p>
        ) : null}
        <p className="text-[11px] text-ink-faint">
          Price levels:{" "}
          <a href={PRICE_LEVELS_SOURCE.url} className="underline" target="_blank" rel="noreferrer">
            {PRICE_LEVELS_SOURCE.name}
          </a>{" "}
          ({PRICE_LEVELS_SOURCE.licence}), {estimate.priceLevelsYear}. An estimate, not a quote.
        </p>
      </div>
    </Panel>
  );
}
