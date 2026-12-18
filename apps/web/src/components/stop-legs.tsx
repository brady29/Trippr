"use client";

import { LEG_MODES, LEG_STATUSES, type Hub, type HubKind, type Leg, type LegMode, type LegStatus, type StopView, type TravelOptionsResult } from "@gadaboo/contracts";
import { TRAVEL_LABEL } from "@gadaboo/rules";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState, type ComponentProps, type ReactNode } from "react";
import { api } from "@/lib/api";
import { hubCode, hubKindFor, likelyHub, OPTION_LEG, returnHomeLegBody } from "@/lib/hubs";
import {
  defaultOffset,
  deviceZone,
  formatLegTime,
  joinDateTime,
  offsetForZone,
  splitDateTime,
  useHubSearch,
  useLegPrivate,
  UTC_OFFSETS,
} from "@/lib/explorer";
import { useRouteEdit } from "@/lib/route-save";
import { useConfirm } from "./confirm";
import { ModeIcon, PlusIcon, XIcon } from "./icons";
import { FlightPricePanel } from "./flight-prices";
import { MapsLink } from "./maps-link";
import { useToast } from "./toast";
import { Button, Input, Label, Select } from "./ui";
import { keys } from "@/lib/query-keys";

const MODE_LABEL: Record<LegMode, string> = {
  flight: "Flight",
  hsr: "High-speed train",
  train: "Train",
  road: "Road",
  boat: "Boat",
  maglev: "Maglev",
};
// On a ticket, "Idea" read as an activity idea: it means nothing is booked yet.
const STATUS_LABEL: Record<LegStatus, string> = { idea: "Not booked", held: "On hold", booked: "Booked" };
const STATUS_STYLE: Record<LegStatus, string> = {
  idea: "border border-dashed border-ink-faint text-ink-soft",
  held: "bg-warn/15 text-warn",
  booked: "bg-ok/15 text-ok",
};

/** Search stations or airports; picking one fills the field. */
function HubPicker({
  label,
  value,
  onChange,
  kind,
  cityHint,
}: {
  label: string;
  value: Hub | null;
  onChange: (hub: Hub) => void;
  kind?: HubKind;
  cityHint?: string;
}) {
  const id = useId();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const search = useHubSearch(q.trim(), q.trim() ? undefined : cityHint, kind);
  return (
    <div className="relative">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        role="combobox"
        aria-expanded={open}
        value={open ? q : value ? (hubCode(value) === value.name ? value.name : `${value.name} (${hubCode(value)})`) : ""}
        placeholder={kind === "airport" ? "Airport name or code" : "Station or airport"}
        onFocus={() => {
          setQ("");
          setOpen(true);
        }}
        onChange={(e) => setQ(e.target.value)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
      />
      {open && search.data?.length ? (
        <ul role="listbox" className="absolute z-30 mt-1 max-h-60 w-full overflow-auto rounded-lg border border-line bg-card py-1 shadow-lg">
          {search.data.map((h) => (
            <li key={`${h.kind}:${h.id}`}>
              <button
                type="button"
                role="option"
                aria-selected={value?.id === h.id}
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-paper"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onChange(h);
                  setOpen(false);
                }}
              >
                <ModeIcon mode={h.kind === "airport" ? "flight" : "train"} className={h.kind === "airport" ? "text-sky" : "text-rail"} />
                <span className="min-w-0 flex-1 truncate">{h.name}</span>
                <span className="font-mono text-xs text-ink-faint">{hubCode(h)}</span>
                <span className="text-xs text-ink-faint">{h.cityName}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** An input sized by its row rather than filling it (the shared Input is always full width). */
const FIELD = "h-10 min-w-0 rounded-lg border border-line bg-card px-3 text-sm text-ink placeholder:text-ink-faint focus:border-ink-soft focus:outline-none";

/**
 * A local date and time with its UTC offset. The date starts on the day the plan expects (so nobody pages a
 * calendar forward from today to next May), and the offset follows the place's own time zone on that date,
 * daylight saving included, until someone sets it by hand. Nothing is saved until a time is typed.
 */
function DateTimeField({
  label,
  value,
  onChange,
  tz,
  cityCode,
  defaultDate,
}: {
  label: string;
  value?: string | null;
  onChange: (v: string | null) => void;
  /** The place's IANA zone, when known. */
  tz?: string | null;
  cityCode?: string;
  /** The day to start on when the ticket has no time yet. */
  defaultDate?: string;
}) {
  const id = useId();
  const split = splitDateTime(value);
  const [date, setDate] = useState(split.local ? split.local.slice(0, 10) : (defaultDate ?? ""));
  const [time, setTime] = useState(split.local ? split.local.slice(11, 16) : "");
  const guess = (d: string, t: string) => offsetForZone(tz, d || defaultDate, t) ?? defaultOffset(cityCode);
  const [byHand, setByHand] = useState(Boolean(split.offset));
  const [offset, setOffset] = useState(split.offset ?? guess(date, time));
  const emit = (d: string, t: string, o: string) => onChange(d && t ? joinDateTime(`${d}T${t}`, o) : null);
  // A different station (another city, another zone) moves the offset with it, unless it was set by hand.
  useEffect(() => {
    if (byHand) return;
    const next = offsetForZone(tz, date || defaultDate, time) ?? defaultOffset(cityCode);
    if (next !== offset) {
      setOffset(next);
      emit(date, time, next);
    }
    // Only the place changing should re-run this; date and time changes are handled where they happen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tz, cityCode]);
  const change = (d: string, t: string) => {
    const o = byHand ? offset : guess(d, t);
    setDate(d);
    setTime(t);
    setOffset(o);
    emit(d, t, o);
  };
  return (
    <fieldset>
      <legend className="mb-1 block text-xs font-medium text-ink-soft">{label}</legend>
      <div className="flex flex-wrap gap-1.5">
        <input id={id} type="date" aria-label={`${label}: date`} value={date} onChange={(e) => change(e.target.value, time)} className={`${FIELD} min-w-[8.75rem] flex-1`} />
        <input type="time" aria-label={`${label}: time`} value={time} onChange={(e) => change(date, e.target.value)} className={`${FIELD} w-[7rem] flex-none`} />
        <Select
          aria-label={`${label}: UTC offset`}
          title="The time zone's offset from UTC. I set it from the place and the date, so change it only if it's wrong."
          value={offset}
          onChange={(e) => {
            setByHand(true);
            setOffset(e.target.value);
            emit(date, time, e.target.value);
          }}
          className="w-[7.75rem] flex-none"
        >
          {[...new Set([offset, ...UTC_OFFSETS])].sort((a, b) => Number(a.replace(":", ".").replace("+", "")) - Number(b.replace(":", ".").replace("+", ""))).map((o) => (
            <option key={o} value={o}>
              UTC{o}
            </option>
          ))}
        </Select>
      </div>
      {date && !time ? <p className="mt-1 text-[11px] text-ink-faint">Add a time to save it.</p> : null}
    </fieldset>
  );
}

/** The likely station or airport in a city for this way of travelling, to start the form with. */
function useLikelyHub(cityCode: string | undefined, mode: LegMode, enabled: boolean): Hub | null {
  const search = useHubSearch("", cityCode, hubKindFor(mode), enabled && Boolean(cityCode));
  if (!enabled || !cityCode || !search.data) return null;
  // Its own stations and airports first; ones that merely serve the city (a neighbour's airport) only if it has none.
  const own = search.data.filter((h) => h.cityCode === cityCode);
  return likelyHub(own.length ? own : search.data, mode) ?? null;
}

function LegForm({
  initial,
  formId,
  defaultMode,
  toCityCode,
  prevCityCode,
  toTz,
  prevTz,
  defaultDate,
  canSeePrivate,
  pending,
  onSave,
  onCancel,
}: {
  initial?: Leg;
  /** Unique per form on the page, for the field ids. */
  formId: string;
  defaultMode: LegMode;
  /** Where the ticket goes: the stop's city, or home. Used to suggest hubs and time zones. */
  toCityCode?: string;
  prevCityCode?: string;
  /** The time zones at each end, when known. */
  toTz?: string | null;
  prevTz?: string | null;
  /** The day the plan expects this ticket on (the stop's arrival day, or the day you leave for home). */
  defaultDate?: string;
  canSeePrivate: boolean;
  pending: boolean;
  onSave: (body: {
    mode: LegMode;
    /** The whole Hub at each end: the request names it by kind and id, the Preview shows its name. */
    from: Hub;
    to: Hub;
    operator: string | null;
    number: string | null;
    departAt: string | null;
    arriveAt: string | null;
    priceCad: number | null;
    status: LegStatus;
    bookingRef?: string | null;
    freeCancelUntil?: string | null;
  }) => void;
  onCancel: () => void;
}) {
  const [mode, setMode] = useState<LegMode>(initial?.mode ?? defaultMode);
  // A new ticket starts with the likely station or airport at each end; picking one by hand keeps that choice.
  const [pickedFrom, setFrom] = useState<Hub | null | undefined>(initial?.from);
  const [pickedTo, setTo] = useState<Hub | null | undefined>(initial?.to);
  const likelyFrom = useLikelyHub(prevCityCode, mode, !initial && pickedFrom === undefined);
  const likelyTo = useLikelyHub(toCityCode, mode, !initial && pickedTo === undefined);
  const from = pickedFrom === undefined ? likelyFrom : pickedFrom;
  const to = pickedTo === undefined ? likelyTo : pickedTo;
  const [operator, setOperator] = useState(initial?.operator ?? "");
  const [number, setNumber] = useState(initial?.number ?? "");
  const [departAt, setDepartAt] = useState<string | null>(initial?.departAt ?? null);
  const [arriveAt, setArriveAt] = useState<string | null>(initial?.arriveAt ?? null);
  const [price, setPrice] = useState(initial?.priceCad != null ? String(initial.priceCad) : "");
  const [status, setStatus] = useState<LegStatus>(initial?.status ?? "idea");
  const [freeCancel, setFreeCancel] = useState(initial?.freeCancelUntil ?? "");
  const priv = useLegPrivate(initial?.id ?? "", Boolean(initial && canSeePrivate));
  const [bookingRef, setBookingRef] = useState<string | undefined>(undefined);
  const kind = hubKindFor(mode);

  return (
    <form
      className="space-y-2.5 rounded-xl border border-ink-faint/50 bg-paper p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!from || !to) return;
        onSave({
          mode,
          from,
          to,
          operator: operator.trim() || null,
          number: number.trim() || null,
          departAt,
          arriveAt,
          priceCad: price ? Number(price) : null,
          status,
          freeCancelUntil: status === "booked" && freeCancel ? freeCancel : null,
          ...(canSeePrivate && bookingRef !== undefined ? { bookingRef: bookingRef.trim() || null } : {}),
        });
      }}
    >
      <div className="grid gap-2 sm:grid-cols-[10rem_minmax(0,1fr)_minmax(0,1fr)]">
        <div>
          <Label htmlFor={`leg-mode-${formId}`}>Mode</Label>
          <Select id={`leg-mode-${formId}`} value={mode} onChange={(e) => setMode(e.target.value as LegMode)} className="w-full">
            {LEG_MODES.map((m) => (
              <option key={m} value={m}>
                {MODE_LABEL[m]}
              </option>
            ))}
          </Select>
        </div>
        <HubPicker label="From" value={from} onChange={setFrom} kind={kind} cityHint={prevCityCode} />
        <HubPicker label="To" value={to} onChange={setTo} kind={kind} cityHint={toCityCode} />
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div>
          <Label htmlFor={`leg-op-${formId}`}>Operator</Label>
          <Input id={`leg-op-${formId}`} value={operator} onChange={(e) => setOperator(e.target.value)} placeholder="ANA, China Railway" />
        </div>
        <div>
          <Label htmlFor={`leg-no-${formId}`}>Number</Label>
          <Input id={`leg-no-${formId}`} value={number} onChange={(e) => setNumber(e.target.value)} placeholder="NH963, G2201" />
        </div>
        <div>
          <Label htmlFor={`leg-price-${formId}`}>Price per person</Label>
          <Input id={`leg-price-${formId}`} type="number" inputMode="decimal" min={0} step="any" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="CAD" />
        </div>
        <div>
          <Label htmlFor={`leg-status-${formId}`}>Status</Label>
          <Select id={`leg-status-${formId}`} value={status} onChange={(e) => setStatus(e.target.value as LegStatus)} className="w-full">
            {LEG_STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <div className="grid gap-2.5">
        <DateTimeField
          label="Departs (local time)"
          value={departAt}
          onChange={setDepartAt}
          tz={!from || from.cityCode === prevCityCode ? prevTz : null}
          cityCode={from?.cityCode ?? prevCityCode}
          defaultDate={defaultDate}
        />
        <DateTimeField
          label="Arrives (local time)"
          value={arriveAt}
          onChange={setArriveAt}
          tz={!to || to.cityCode === toCityCode ? toTz : null}
          cityCode={to?.cityCode ?? toCityCode}
          defaultDate={defaultDate}
        />
      </div>
      {status === "booked" ? (
        <div className="sm:w-1/2">
          <Label htmlFor={`leg-cancel-${formId}`}>Free cancellation until (optional)</Label>
          <Input id={`leg-cancel-${formId}`} type="date" value={freeCancel} onChange={(e) => setFreeCancel(e.target.value)} />
        </div>
      ) : null}
      {canSeePrivate ? (
        <div>
          <Label htmlFor={`leg-ref-${formId}`}>Booking reference (editors only)</Label>
          <Input
            id={`leg-ref-${formId}`}
            value={bookingRef ?? priv.data?.bookingRef ?? ""}
            onChange={(e) => setBookingRef(e.target.value)}
            placeholder="Not shown to viewers"
            autoComplete="off"
          />
        </div>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" variant="primary" disabled={pending || !from || !to}>
          {initial ? "Save ticket" : "Add ticket"}
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** A list of tickets with add, edit and remove: the legs into a stop, or the tickets home. */
function LegList({
  routeId,
  legs,
  formId,
  defaultMode,
  toCityCode,
  prevCityCode,
  toTz,
  prevTz,
  defaultDate,
  canEdit,
  pricesOn,
  lead,
  emptyText,
  testId,
  openNew,
  onAdd,
  extra,
  estimateCad,
}: {
  routeId: string;
  legs: Leg[];
  formId: string;
  defaultMode: LegMode;
  toCityCode?: string;
  prevCityCode?: string;
  toTz?: string | null;
  prevTz?: string | null;
  defaultDate?: string;
  canEdit: boolean;
  pricesOn: boolean;
  lead: ReactNode;
  emptyText: string;
  testId: string;
  /** Changes when something outside asks for the new-leg form ("Did you book it?"). */
  openNew?: number;
  onAdd: (body: Parameters<ComponentProps<typeof LegForm>["onSave"]>[0], done: () => void) => void;
  /** Extra quick actions under "Add a ticket"; given a way to open the new-ticket form. */
  extra?: (openForm: () => void) => ReactNode;
  /** The modelled per-person cost of the whole journey, shown as "about $X" on a lone ticket with no price. */
  estimateCad?: number | null;
}) {
  const write = useRouteEdit(routeId);
  const confirm = useConfirm();
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [pricesFor, setPricesFor] = useState<string | null>(null);
  useEffect(() => {
    if (openNew && canEdit) setEditing("new");
  }, [openNew, canEdit]);
  // A price-drop notice links to the route with ?leg=<id>: open that flight's prices, chart and watch.
  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get("leg");
    if (wanted && legs.some((l) => l.id === wanted)) setPricesFor(wanted);
    // Only when the page opens; the legs arrive with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const extraNode = canEdit && editing === null ? extra?.(() => setEditing("new")) : null;

  return (
    <div className="space-y-1.5" data-testid={testId}>
      <div className={`flex justify-between gap-3 ${extraNode ? "items-start" : "items-center"}`}>
        {lead}
        {canEdit && editing === null ? (
          <div className="flex shrink-0 flex-col items-end gap-1">
            <button onClick={() => setEditing("new")} className="inline-flex min-h-6 items-center gap-1 text-xs font-medium text-sky hover:underline" data-testid="add-leg">
              <PlusIcon className="h-3.5 w-3.5" /> Add a ticket
            </button>
            {extraNode}
          </div>
        ) : null}
      </div>
      {legs.length === 0 && editing === null && canEdit ? <p className="text-xs text-ink-faint">{emptyText}</p> : null}
      <ol className="space-y-1">
        {legs.map((leg) =>
          editing === leg.id ? (
            <li key={leg.id}>
              <LegForm
                initial={leg}
                formId={`${formId}-${leg.id}`}
                defaultMode={defaultMode}
                toCityCode={toCityCode}
                prevCityCode={prevCityCode}
                toTz={toTz}
                prevTz={prevTz}
                defaultDate={defaultDate}
                canSeePrivate={canEdit}
                pending={write.isPending}
                onCancel={() => setEditing(null)}
                onSave={(body) => write.mutate({ kind: "patchLeg", legId: leg.id, body }, { onSuccess: () => setEditing(null) })}
              />
            </li>
          ) : (
            <li key={leg.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-paper px-2.5 py-1.5 text-xs">
              <ModeIcon mode={leg.mode === "maglev" ? "train" : leg.mode} className={leg.mode === "flight" ? "text-sky" : "text-rail"} />
              <span className="inline-flex items-center gap-1 font-mono font-semibold" title={`${leg.from.name} → ${leg.to.name}`}>
                {hubCode(leg.from)}
                <MapsLink name={leg.from.name} near={leg.from.cityName} lat={leg.from.lat} lon={leg.from.lon} label="" />
                → {hubCode(leg.to)}
                <MapsLink name={leg.to.name} near={leg.to.cityName} lat={leg.to.lat} lon={leg.to.lon} label="" />
              </span>
              {leg.operator || leg.number ? (
                <span className="text-ink-soft">{[leg.operator, leg.number].filter(Boolean).join(" ")}</span>
              ) : null}
              {leg.departAt ? <span className="text-ink-soft">{formatLegTime(leg.departAt)}</span> : null}
              {leg.priceCad != null ? (
                <span className="font-mono" title={leg.priceSource ? `Estimated from recent searches (${leg.priceAsOf ?? "recent"})` : undefined}>
                  {leg.priceSource ? "~" : ""}${leg.priceCad}
                </span>
              ) : estimateCad != null && legs.length === 1 ? (
                <span className="font-mono text-ink-faint" title="My estimate per person, not a fare. Add the price when you book." data-testid="leg-estimate">
                  about ${Math.round(estimateCad)}
                </span>
              ) : null}
              <span className={`rounded-full px-1.5 py-px text-xs font-semibold ${STATUS_STYLE[leg.status]}`}>{STATUS_LABEL[leg.status]}</span>
              {pricesOn && leg.mode === "flight" && leg.from.kind === "airport" && leg.to.kind === "airport" ? (
                <button
                  onClick={() => setPricesFor(pricesFor === leg.id ? null : leg.id)}
                  className="font-medium text-sky hover:underline"
                  aria-expanded={pricesFor === leg.id}
                  aria-label={`Prices for ${hubCode(leg.from)} to ${hubCode(leg.to)}`}
                >
                  Prices
                </button>
              ) : null}
              {canEdit ? (
                <span className="ml-auto flex items-center gap-2">
                  <button onClick={() => setEditing(leg.id)} className="text-sky hover:underline" aria-label={`Edit the ticket ${hubCode(leg.from)} to ${hubCode(leg.to)}`}>
                    Edit
                  </button>
                  <button
                    onClick={async () => {
                      const yes = await confirm({
                        title: `Remove the ${MODE_LABEL[leg.mode].toLowerCase()} ${leg.from.name} → ${leg.to.name}?`,
                        body: leg.status === "booked" ? "It's marked as booked. Removing it here doesn't cancel anything with the operator." : undefined,
                        confirmLabel: "Remove ticket",
                        danger: true,
                      });
                      if (yes) write.mutate({ kind: "deleteLeg", legId: leg.id });
                    }}
                    className="tap -m-1 rounded p-1 text-ink-faint hover:bg-err/10 hover:text-err"
                    aria-label={`Remove the ticket ${hubCode(leg.from)} to ${hubCode(leg.to)}`}
                  >
                    <XIcon className="h-3.5 w-3.5" />
                  </button>
                </span>
              ) : null}
              {pricesFor === leg.id ? <FlightPricePanel legId={leg.id} /> : null}
            </li>
          ),
        )}
      </ol>
      {editing === "new" ? (
        <LegForm
          formId={`${formId}-new`}
          defaultMode={defaultMode}
          toCityCode={toCityCode}
          prevCityCode={prevCityCode}
          toTz={toTz}
          prevTz={prevTz}
          defaultDate={defaultDate}
          canSeePrivate={canEdit}
          pending={write.isPending}
          onCancel={() => setEditing(null)}
          onSave={(body) => onAdd(body, () => setEditing(null))}
        />
      ) : null}
    </div>
  );
}

const sectionLabel = (text: string) => <span className="text-xs font-semibold text-ink-faint">{text}</span>;

/** "Getting here": the ticket segments into this stop, between real stations and airports. */
export function StopLegs({
  routeId,
  stop,
  prevCityCode,
  prevTz,
  canEdit,
  pricesOn = false,
  lead,
  openNew,
}: {
  routeId: string;
  stop: StopView;
  prevCityCode?: string;
  /** The time zone of where the ticket leaves from; without a stop before, that's home (this device's zone). */
  prevTz?: string | null;
  canEdit: boolean;
  /** Flight price tracking is on: flights between airports get a "Prices" button. */
  pricesOn?: boolean;
  /** Shown at the head of the list in place of the "Getting here" label (the stop card's travel-mode row). */
  lead?: ReactNode;
  openNew?: number;
}) {
  const write = useRouteEdit(routeId);
  return (
    <LegList
      routeId={routeId}
      legs={stop.legs ?? []}
      formId={stop.id}
      defaultMode={stop.arriveMode as LegMode}
      toCityCode={stop.city.code}
      prevCityCode={prevCityCode}
      toTz={stop.city.tz}
      prevTz={prevCityCode ? prevTz : deviceZone()}
      defaultDate={stop.arrive}
      canEdit={canEdit}
      pricesOn={pricesOn}
      lead={lead ?? sectionLabel("Getting here")}
      emptyText="No tickets yet. Add the flight or train that gets you here."
      testId="stop-legs"
      openNew={openNew}
      onAdd={(body, done) => write.mutate({ kind: "addLeg", stopId: stop.id, body }, { onSuccess: done })}
    />
  );
}

/**
 * "+ Return home": one click adds the recommended way from the last stop back
 * home (flight, train, whatever ranks best) as an idea ticket, between the
 * main airports or stations, with no price: the Estimate models it until
 * someone enters or books one. If no hubs fit, it opens the form instead.
 */
function ReturnHomeButton({
  routeId,
  lastCityCode,
  homeCityCode,
  travellers,
  openForm,
}: {
  routeId: string;
  lastCityCode: string;
  homeCityCode: string;
  travellers: number;
  openForm: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const write = useRouteEdit(routeId);
  const [busy, setBusy] = useState(false);

  const hubFor = async (city: string, mode: LegMode, stations: string[]) => {
    const kind = hubKindFor(mode);
    const params = new URLSearchParams({ q: "", city, limit: "50" });
    if (kind) params.set("kind", kind);
    const found = await qc.fetchQuery({ queryKey: keys.returnHomeHubs(city, kind), queryFn: () => api<Hub[]>(`/hubs?${params}`), staleTime: 10 * 60_000 });
    return stations.map((k) => found.find((h) => h.stationKind === k)).find(Boolean) ?? found[0];
  };

  const add = async () => {
    setBusy(true);
    try {
      const result = await qc.fetchQuery({
        queryKey: keys.travelOptions(lastCityCode, homeCityCode, travellers, "balanced"),
        queryFn: () => api<TravelOptionsResult>(`/travel-options?from=${lastCityCode}&to=${homeCityCode}&travellers=${travellers}&priority=balanced`),
        staleTime: 10 * 60_000,
      });
      const ranked = [...result.options].sort((a, b) => Number(b.recommended) - Number(a.recommended));
      for (const option of ranked) {
        const { mode, stations } = OPTION_LEG[option.mode];
        const [from, to] = await Promise.all([hubFor(lastCityCode, mode, stations), hubFor(homeCityCode, mode, stations)]);
        if (!from || !to || from.id === to.id) continue;
        write.mutate(
          { kind: "addHomeLeg", body: returnHomeLegBody(option, from, to) },
          { onSuccess: () => toast(`Added ${TRAVEL_LABEL[option.mode].toLowerCase()} home: ${hubCode(from)} → ${hubCode(to)}`, "ok") },
        );
        return;
      }
      toast("I couldn't find a ready-made way home. Add the ticket by hand.", "error");
      openForm();
    } catch (e) {
      toast(e instanceof Error ? e.message : "I couldn't work out the way home", "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      onClick={() => void add()}
      disabled={busy || write.isPending}
      className="inline-flex items-center gap-1 text-xs font-medium text-sky hover:underline disabled:opacity-50"
      data-testid="return-home"
    >
      <PlusIcon className="h-3.5 w-3.5" /> {busy ? "Finding the way home…" : "Return home"}
    </button>
  );
}

/** "Getting home": the tickets after the last stop. A booked one fixes the home date. */
export function HomeLegs({
  routeId,
  legs,
  lastCityCode,
  lastTz,
  leaveDate,
  homeCityCode,
  travellers = 1,
  canEdit,
  pricesOn = false,
  openNew,
  estimateCad,
  mode = "flight",
}: {
  routeId: string;
  legs: Leg[];
  /** How the group is likely to go home: the form starts on it, and by road there is no ticket to chase. */
  mode?: LegMode;
  lastCityCode?: string;
  /** The last stop's time zone and the day the plan leaves it. */
  lastTz?: string | null;
  leaveDate?: string;
  homeCityCode?: string | null;
  travellers?: number;
  canEdit: boolean;
  pricesOn?: boolean;
  openNew?: number;
  /** The Estimate's modelled per-person cost of getting home, when it isn't known money. */
  estimateCad?: number | null;
}) {
  const write = useRouteEdit(routeId);
  const driving = mode === "road";
  const canReturn = !driving && Boolean(lastCityCode && homeCityCode && lastCityCode !== homeCityCode && legs.length === 0);
  return (
    <LegList
      routeId={routeId}
      legs={legs}
      formId="home"
      defaultMode={mode}
      toCityCode={homeCityCode ?? undefined}
      prevCityCode={lastCityCode}
      toTz={deviceZone()}
      prevTz={lastTz}
      defaultDate={leaveDate}
      canEdit={canEdit}
      pricesOn={pricesOn}
      lead={sectionLabel("Getting home")}
      emptyText={
        driving
          ? "You're driving home, so there's no ticket to book. Add one if part of the way is a ferry or a bus."
          : "No ticket home yet. Once you book it, I'll keep the home date fixed when you change the plan."
      }
      testId="home-legs"
      openNew={openNew}
      estimateCad={estimateCad}
      onAdd={(body, done) => write.mutate({ kind: "addHomeLeg", body }, { onSuccess: done })}
      extra={
        canReturn
          ? (openForm) => (
              <ReturnHomeButton routeId={routeId} lastCityCode={lastCityCode!} homeCityCode={homeCityCode!} travellers={travellers} openForm={openForm} />
            )
          : undefined
      }
    />
  );
}
