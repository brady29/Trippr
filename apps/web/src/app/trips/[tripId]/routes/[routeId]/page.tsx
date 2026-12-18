"use client";

import { deriveRoute, hasRole, type City, type RouteView, type StopView } from "@gadaboo/contracts";
import {
  bookingNames,
  describeAnchors,
  editImpact,
  tripStyle,
  type BudgetStyle,
  fixesFor,
  stayClimate,
  HOME,
  listNames,
  nextToBook,
  planInsert,
  planNights,
  type RuleStop,
  setOffDate,
  shortDate,
  stopPace,
  TRAVEL_LABEL,
  tripShape,
  type Check,
  type EditImpact,
  type Fix,
  type NextToBookItem,
  type NightsChange,
  type NightsPlan,
  withNights,
} from "@gadaboo/rules";
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
} from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { AddStop } from "@/components/add-stop";
import { ChangeBar, GuardDialog, impactParts, impactSentences, IssueStrip, nightsMessage, today, TradePanel, type Change, type Guard } from "@/components/anchors";
import { HomeCard } from "@/components/home-card";
import { RouteSkeleton } from "@/components/offline";
import { BetterOrder, MapOrLine } from "@/components/route-views";
import { BookedPrompt, NextToBook, useBookedPrompt } from "@/components/next-to-book";
import { BudgetFlow } from "@/components/budget-flow";
import { ChangeHistory, ChangeNotices } from "@/components/change-history";
import { BudgetPanel, roughCad } from "@/components/budget-panel";
import { ChecksPanel } from "@/components/checks-panel";
import { FlightNotices } from "@/components/flight-prices";
import { ScreenError } from "@/components/screen-error";
import { BoardHeader, BoardStat, RequireAuth } from "@/components/shell";
import { StopCard } from "@/components/stop-card";
import { StopCarousel } from "@/components/stop-carousel";
import { GuidesChip } from "@/components/guides";
import { StopLegs } from "@/components/stop-legs";
import { TravelOptions } from "@/components/travel-options";
import { StaySummary } from "@/components/stay-summary";
import { TripStrip } from "@/components/trip-strip";
import { useToast } from "@/components/toast";
import { ActionMenu, Tag, type MenuAction } from "@/components/ui";
import { api, download } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useTripFlightPrices } from "@/lib/flights";
import { likedIdeas } from "@/lib/liked";
import { useCitySearch, useClimate, usePlanToggle, useRoute, useRouteEdit, useRouteLibrary, type SavedEdit } from "@/lib/queries";
import { changeBar, dragOrder, moveLabel as describeMove, nightsInverse, pushUndo, stepOrder } from "@/lib/route-edits";

// The drawers open on demand, so their code loads then rather than with the page.
const ActivityDrawer = dynamic(() => import("@/components/activity-drawer").then((m) => m.ActivityDrawer), { ssr: false });
const HotelDrawer = dynamic(() => import("@/components/hotel-drawer").then((m) => m.HotelDrawer), { ssr: false });
const ShareSheet = dynamic(() => import("@/components/share-sheet").then((m) => m.ShareSheet), { ssr: false });

/** A link that looks like a small board button (a link holding a button would take two Tab stops). */
const BOARD_LINK =
  "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-board-3 bg-board-2 px-2.5 text-xs font-medium text-amber-soft transition-colors hover:border-amber-soft/40 hover:text-amber";

/** The summary column's sections, in the order they sit. */
const SUMMARY_SECTIONS = [
  ["side-map", "Map"],
  ["side-next", "To book"],
  ["side-checks", "Checks"],
  ["trip-cost", "Cost"],
  ["side-money", "Money"],
] as const;

/** Brings one of the summary's sections into view. */
function jumpTo(id: string) {
  const target = document.getElementById(id);
  if (!target) return;
  const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
  // Focus goes with the view, so the next Tab carries on from the section and a screen reader reads it. Without
  // this the page scrolled and the keyboard stayed on the link, 190 Tab stops away from what it had just shown.
  target.setAttribute("tabindex", "-1");
  target.focus({ preventScroll: true });
  // Beside the stops the summary scrolls in its own box: move that and leave the page where it is. (Asking the
  // browser to bring the section into view would scroll both, and the header would slide away for no reason.)
  const box = target.closest("aside");
  if (box && box.scrollHeight > box.clientHeight + 1 && getComputedStyle(box).overflowY !== "visible") {
    const top = target.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
    // Leave room for the links, which stay at the top of the box.
    box.scrollTo({ top: Math.max(0, top - 44), behavior });
    return;
  }
  target.scrollIntoView({ behavior, block: "start" });
}

/** Links to the summary's sections. A section that isn't on the page (nothing left to book, say) has no link. */
function JumpLinks({ label, lead, className = "", version }: { label: string; lead?: string; className?: string; version: number }) {
  const [present, setPresent] = useState<string[]>(SUMMARY_SECTIONS.map(([id]) => id));
  // Which sections are there depends on the route (nothing left to book, no budget set): look again whenever
  // the route changes.
  useEffect(() => {
    const now = SUMMARY_SECTIONS.map(([id]) => id).filter((id) => document.getElementById(id)?.childElementCount);
    setPresent((was) => (was.join() === now.join() ? was : now));
  }, [version]);
  return (
    <nav aria-label={label} className={`flex flex-wrap items-center gap-1.5 text-xs ${className}`} data-testid="summary-links">
      {lead ? <span className="mr-0.5 text-ink-faint">{lead}</span> : null}
      {SUMMARY_SECTIONS.filter(([id]) => present.includes(id)).map(([id, text]) => (
        <button
          key={id}
          type="button"
          onClick={() => jumpTo(id)}
          className="inline-flex min-h-7 items-center rounded-full border border-line bg-card px-2.5 font-medium text-ink-soft hover:border-ink-faint hover:text-ink"
        >
          {text}
        </button>
      ))}
    </nav>
  );
}

function Editor({ view }: { view: RouteView }) {
  const { me } = useAuth();
  const routeId = view.route.id;
  const canEdit = hasRole(view.role, "editor");
  const edit = useRouteEdit(routeId);
  const qc = useQueryClient();
  const library = useRouteLibrary(routeId);
  const plan = usePlanToggle(routeId);
  const climate = useClimate(view.stops.map((s) => s.city.code));
  const flightPrices = useTripFlightPrices(view.trip.id);
  const toast = useToast();
  const [drawerStop, setDrawerStop] = useState<string | null>(null);
  const [hotelStop, setHotelStop] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const ids = view.stops.map((s) => s.id);
  const start = view.trip.startDate;
  // The cost estimate follows the style sliders at once; the owner's choice is saved a moment later.
  const { styleStay, styleFood, styleActivities, styleFlight } = view.trip;
  const savedStyle = useMemo(() => tripStyle({ styleStay, styleFood, styleActivities, styleFlight }), [styleStay, styleFood, styleActivities, styleFlight]);
  const [style, setStyle] = useState<BudgetStyle>(savedStyle);
  const styleSave = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!styleSave.current) setStyle(savedStyle);
  }, [savedStyle]);
  useEffect(() => () => void (styleSave.current && clearTimeout(styleSave.current)), []);
  // The route as the rules see it, and the estimate at the sliders' style: one derivation, as the server's.
  const {
    view: shown,
    rules: { stops: rules, home },
  } = useMemo(() => deriveRoute(view, { style }), [view, style]);
  const { estimate } = shown;
  const changeStyle = (next: BudgetStyle) => {
    setStyle(next);
    if (view.role !== "owner") return;
    if (styleSave.current) clearTimeout(styleSave.current);
    styleSave.current = setTimeout(() => {
      void api(`/trips/${view.trip.id}`, { method: "PATCH", body: { styleStay: next.stay, styleFood: next.food, styleActivities: next.activities, styleFlight: next.flight } })
        .then(() => {
          styleSave.current = null;
          void qc.invalidateQueries({ queryKey: ["route", routeId] });
          void qc.invalidateQueries({ queryKey: ["trip", view.trip.id] });
        })
        .catch((e: Error) => {
          styleSave.current = null;
          toast(e.message, "error");
        });
    }, 500);
  };
  const anchors = useMemo(() => describeAnchors(start, rules, home), [start, rules, home]);
  const hasBookings = anchors.anchors.some((a) => a.strength === "booked");
  // Checks that belong to a stop (or the trip home), each with the fixes the engine finds.
  const issues = useMemo(() => {
    const out = new Map<string, { check: Check; fixes: Fix[] }[]>();
    for (const check of view.checks.checks) {
      if (check.level !== "warn" && check.level !== "error") continue;
      const key = check.kind === "home-day" || check.kind === "return-window" ? HOME : check.stopId;
      if (!key) continue;
      out.set(key, [...(out.get(key) ?? []), { check, fixes: fixesFor(start, rules, check, home, view.trip.latestReturn) }]);
    }
    return out;
  }, [view.checks.checks, start, rules, home, view.trip.latestReturn]);
  const flightPricesData = flightPrices.data;
  const nextItems = useMemo(
    () =>
      nextToBook({
        startDate: start,
        stops: rules,
        home,
        today: today(),
        fareVerdicts:
          view.route.isCurrent && flightPricesData?.enabled ? Object.fromEntries(flightPricesData.items.map((i) => [i.stopId, i.verdict])) : {},
      }),
    [start, rules, home, view.route.isCurrent, flightPricesData],
  );
  const homeSearch = useCitySearch(view.trip.homeCity ?? "");
  const homeName = view.trip.homeCity?.trim().toLowerCase() ?? "";
  const homeCity = homeSearch.data?.find((c) => c.code.toLowerCase() === homeName || c.name.toLowerCase() === homeName);
  const shape = tripShape(view.trip);
  // Where the first stop is reached from: the home city picked from the list.
  const homeOrigin = view.trip.homeCityCode
    ? {
        code: view.trip.homeCityCode,
        name: homeCity?.code === view.trip.homeCityCode ? homeCity.name : (view.trip.homeCity ?? view.trip.homeCityCode),
        countryIso: homeCity?.code === view.trip.homeCityCode ? homeCity.countryIso : "",
      }
    : null;
  const prompt = useBookedPrompt();
  const [openLeg, setOpenLeg] = useState<{ stopId: string; n: number } | null>(null);
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    try {
      setCompact(localStorage.getItem("trippr.compact") === "1");
    } catch {
      // Storage can be blocked; the detailed view is the default.
    }
  }, []);
  // The stops as a carousel (one city in front, the others turned in at the sides) or as the long list. The
  // carousel is the default; the list is kept for dragging stops about and for reading the whole route at once.
  const [ring, setRing] = useState(true);
  const [ringStop, setRingStop] = useState<string | null>(null);
  useEffect(() => {
    try {
      setRing(localStorage.getItem("trippr.stopView") !== "list");
    } catch {
      // Storage can be blocked; the carousel is the default.
    }
  }, []);
  const toggleRing = () => {
    setRing((r) => {
      try {
        localStorage.setItem("trippr.stopView", r ? "list" : "ring");
      } catch {
        // Not remembered, but still switches.
      }
      return !r;
    });
  };
  const toggleCompact = () => {
    setCompact((c) => {
      try {
        localStorage.setItem("trippr.compact", c ? "0" : "1");
      } catch {
        // Not remembered, but still switches.
      }
      return !c;
    });
  };
  /** "I booked it": open the place to record it, the hotel drawer or the leg form. */
  const markBooked = (item: NextToBookItem) => {
    prompt.dismiss();
    if (item.kind === "deadline") {
      document.getElementById(item.stopId ? `stop-${item.stopId}` : "home-card")?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    if (item.kind === "stay" && item.stopId) return setHotelStop(item.stopId);
    const target = item.kind === "home" ? HOME : item.stopId!;
    setOpenLeg({ stopId: target, n: Date.now() });
    document.getElementById(target === HOME ? "home-card" : `stop-${target}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  };
  const planAdd = useCallback(
    (city: City, nights: number, position: number) =>
      planInsert<RuleStop>(start, rules, { id: "new", nights, cityName: city.name, countryIso: city.countryIso, countryName: city.countryName, visaRule: null }, position, home),
    [start, rules, home],
  );
  const [trade, setTrade] = useState<{ stopId: string; delta: number; plan: NightsPlan } | null>(null);
  const [guard, setGuard] = useState<Guard | null>(null);
  // The History sheet: what Gadaboo changed on this trip, with Undo.
  const [history, setHistory] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [dragHint, setDragHint] = useState<string | null>(null);
  // Undo stack of this session's own edits: each entry knows how to put the route back.
  const [stack, setStack] = useState<{ message: string; inverse: SavedEdit }[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  // A stop added or removed (by anyone) makes old reorders meaningless, so the stack starts again.
  const stopCount = ids.length;
  useEffect(() => setStack([]), [stopCount]);

  const record = (message: string, inverse?: SavedEdit) => {
    if (inverse) setStack((s) => pushUndo(s, { message, inverse }));
    setNotice(message);
  };
  const undo = () => {
    const top = stack[stack.length - 1];
    if (!top) return;
    setStack((s) => s.slice(0, -1));
    edit.mutate(top.inverse, { onSuccess: () => setNotice(`Undone: ${top.message}`) });
  };
  const barState = changeBar({ paused: edit.isPaused, notice, undoable: stack.length });
  const bar: Change | null = barState ? { id: 0, message: barState.message, undo: barState.canUndo ? undo : undefined } : null;

  const setNights = (next: NightsChange[], impact: EditImpact) => {
    const message = nightsMessage(view.stops, next, impact, hasBookings);
    const inverse: SavedEdit = { kind: "setNights", nights: nightsInverse(view.stops, next) };
    edit.mutate({ kind: "setNights", nights: next }, { onSuccess: () => record(message, inverse) });
    setTrade(null);
  };

  /** One more or one fewer night: straight away when no booking moves, otherwise ask. */
  const changeNights = (stopId: string, nights: number) => {
    const current = view.stops.find((s) => s.id === stopId)!;
    const delta = nights - current.nights;
    if (delta === 0 || nights < 0) return;
    const plan = planNights(start, rules, stopId, delta, home);
    if (plan.free) setNights(plan.shift.changes, plan.shift.impact);
    else setTrade({ stopId, delta, plan });
  };

  const reorderTo = (stopIds: string[], what: string) => {
    const byId = new Map(rules.map((r) => [r.id, r]));
    const impact = editImpact(start, rules, stopIds.map((id) => byId.get(id)!), home);
    const run = () => {
      const inverse: SavedEdit = { kind: "reorder", stopIds: ids };
      const message = [what, ...impactParts(impact, hasBookings)].join(" · ");
      edit.mutate({ kind: "reorder", stopIds }, { onSuccess: () => record(message, inverse) });
    };
    if (!impact.breaks.length) return run();
    setGuard({ title: `${what}?`, body: impactSentences(impact), confirmLabel: "Move it anyway", onConfirm: run });
  };

  const moveLabel = (stopIds: string[], movedId: string) => describeMove(view.stops, stopIds, movedId);

  const removeStop = (stop: StopView) => {
    const impact = editImpact(start, rules, rules.filter((r) => r.id !== stop.id), home);
    const own = [
      ...stop.legs.filter((l) => l.status === "booked").map((l) => [l.operator, l.number].filter(Boolean).join(" ") || `${l.from.name} → ${l.to.name}`),
      ...stop.stays.filter((s) => s.status === "booked").map((s) => s.hotel.name),
    ];
    setGuard({
      title: `Remove ${stop.city.name} from ${view.route.name}?`,
      body: [
        own.length ? (
          <p key="own">
            <span className="font-medium text-ink">Its bookings go with it:</span> {listNames(own, 4)}. Cancel them with the provider if you need to.
          </p>
        ) : null,
        ...impactSentences(impact),
        <p key="undo">Its tickets and planned activities are removed from this route, and this can&apos;t be undone.</p>,
      ],
      confirmLabel: `Remove ${stop.city.name}`,
      onConfirm: () => edit.mutate({ kind: "deleteStop", stopId: stop.id }, { onSuccess: () => record(`Removed ${stop.city.name}`) }),
    });
  };

  const prospective = (active: string, over: string) => dragOrder(ids, active, over);

  const onDragOver = ({ active, over }: DragOverEvent) => {
    if (!over || active.id === over.id) return setDragHint(null);
    const next = prospective(String(active.id), String(over.id));
    const byId = new Map(rules.map((r) => [r.id, r]));
    const broken = bookingNames(editImpact(start, rules, next.map((id) => byId.get(id)!), home).breaks);
    setDragHint(broken.length ? `Dropping here moves ${listNames(broken)} off ${broken.length === 1 ? "its" : "their"} booked dates` : hasBookings ? "Dropping here keeps every booking" : null);
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setDragHint(null);
    if (!over || active.id === over.id) return;
    const next = prospective(String(active.id), String(over.id));
    reorderTo(next, moveLabel(next, String(active.id)));
  };

  const router = useRouter();
  const exports: MenuAction[] = [
    {
      label: "As text (.txt)",
      onSelect: () => void download(`/routes/${routeId}/export.txt`, "itinerary.txt").catch((e) => toast(String(e.message), "error")),
    },
    {
      label: "As a calendar (.ics)",
      onSelect: () => void download(`/routes/${routeId}/export.ics`, "itinerary.ics").catch((e) => toast(String(e.message), "error")),
    },
  ];
  // A link to one stop (the Itinerary's "pick things to do", "add the ticket") lands on that stop. The stops are
  // drawn after the page arrives, so the browser's own jump to the #anchor finds nothing to jump to.
  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.slice(1));
    if (id.startsWith("stop-")) setRingStop(id.slice("stop-".length));
    if (id.startsWith("stop-") || id === "home-card") document.getElementById(id)?.scrollIntoView({ block: "start" });
  }, []);
  // A stop just added comes round to the front of the carousel.
  const seenStops = useRef<Set<string> | null>(null);
  useEffect(() => {
    const ids = view.stops.map((s) => s.id);
    const added = seenStops.current ? ids.filter((id) => !seenStops.current!.has(id)) : [];
    if (added.length) setRingStop(added.at(-1)!);
    seenStops.current = new Set(ids);
  }, [view.stops]);
  // A stay price-drop notice links here with ?stay=<stop id>: open that stop's Where to stay drawer.
  useEffect(() => {
    const stay = new URLSearchParams(window.location.search).get("stay");
    if (stay) setHotelStop(stay);
  }, []);
  const china = view.checks.visa.find((v) => v.countryIso === "CN");
  // Warnings and errors only: the figures every route has (nights, the home date) aren't things to look at.
  const toLookAt = view.checks.checks.filter((c) => c.level === "warn" || c.level === "error").length;
  const drawer = view.stops.find((s) => s.id === drawerStop);
  const hotelDrawer = view.stops.find((s) => s.id === hotelStop);

  /** One stop's card, in the list or on the carousel. */
  const stopCard = (stop: StopView, i: number, inRing = false) => (
    <StopCard
      key={stop.id}
      as={inRing ? "article" : "li"}
      sortable={!inRing}
      stop={stop}
      index={i}
      count={view.stops.length}
      canEdit={canEdit}
      libraryCount={library.data?.find((l) => l.stopId === stop.id)?.activities.length}
      liked={likedIdeas(library.data?.find((l) => l.stopId === stop.id)?.activities ?? [], stop)}
      climate={climate.data?.items[stop.city.code] ? stayClimate(climate.data.items[stop.city.code]!, stop.arrive, stop.depart) : null}
      climateSource={climate.data?.source}
      lock={anchors.locks[stop.id]}
      pins={anchors.anchors.filter((a) => a.stopId === stop.id)}
      compact={compact}
      guides={<GuidesChip tripId={view.trip.id} cityCode={stop.city.code} cityName={stop.city.name} />}
      pace={stopPace({ nights: stop.nights, arriveAt: stop.legs.at(-1)?.arriveAt, planned: stop.planned })}
      issueCount={issues.get(stop.id)?.length ?? 0}
      issues={issues.get(stop.id)?.map(({ check, fixes }) => (
        <IssueStrip key={check.id} check={check} fixes={fixes} canEdit={canEdit} pending={edit.isPending} onFix={(f) => setNights(f.changes, f.impact)} />
      ))}
      trade={
        trade?.stopId === stop.id ? (
          <TradePanel
            stop={stop}
            stops={view.stops}
            delta={trade.delta}
            plan={trade.plan}
            lock={anchors.locks[stop.id] ?? "free"}
            pending={edit.isPending}
            onPick={(o) => setNights(o.changes, o.impact)}
            onCancel={() => setTrade(null)}
          />
        ) : undefined
      }
      actions={{
        onNights: (nights) => changeNights(stop.id, nights),
        onMode: (arriveMode) => edit.mutate({ kind: "patchStop", stopId: stop.id, body: { arriveMode } }),
        onArriveNote: (arriveNote) => edit.mutate({ kind: "patchStop", stopId: stop.id, body: { arriveNote } }),
        onNotes: (notes) => edit.mutate({ kind: "patchStop", stopId: stop.id, body: { notes } }),
        onCosts: (costs) => edit.mutate({ kind: "patchStop", stopId: stop.id, body: costs }),
        onMove: (delta) => {
          const next = stepOrder(ids, i, delta);
          if (next) reorderTo(next, moveLabel(next, stop.id));
        },
        onRemove: () => removeStop(stop),
        onOpenActivities: () => setDrawerStop(stop.id),
        onPlanIdea: (idea) => plan.mutate({ stopId: stop.id, activityId: idea.id, planned: true, title: idea.title }),
      }}
      getHere={(lead) => (
        <>
          <StopLegs
            routeId={routeId}
            stop={stop}
            prevCityCode={view.stops[i - 1]?.city.code}
            prevTz={view.stops[i - 1]?.city.tz}
            canEdit={canEdit}
            pricesOn={flightPrices.data?.enabled === true}
            lead={lead}
            openNew={openLeg?.stopId === stop.id ? openLeg.n : undefined}
          />
          <TravelOptions
            stop={stop}
            prev={view.stops[i - 1]}
            home={i === 0 ? homeOrigin : null}
            ownCar={i === 0 && shape !== "tour"}
            travellers={view.trip.travellers ?? 1}
            cabin={view.trip.styleFlight ?? 1}
            canEdit={canEdit}
            onUse={(o) =>
              edit.mutate({
                kind: "patchStop",
                stopId: stop.id,
                body: {
                  arriveMode: o.arriveMode,
                  // A modelled price is not a ticket: clear any entered cost so the Estimate models this mode instead of counting it as known money.
                  arriveCostCad: null,
                  ...(stop.arriveNote ? {} : { arriveNote: TRAVEL_LABEL[o.mode] }),
                },
              })
            }
          />
        </>
      )}
      stay={<StaySummary stop={stop} onOpen={() => setHotelStop(stop.id)} />}
    />
  );

  return (
    <>
      <BoardHeader
        title={view.route.name}
        doc={[`${view.route.name} route`, view.trip.name]}
        below={
          <TripStrip
            view={view}
            rules={rules}
            home={home}
            anchors={anchors}
            canEdit={canEdit}
            onChange={(changes, impact) => setNights(changes, impact)}
            onBlocked={(changes, impact, label) =>
              setGuard({ title: `${label}?`, body: impactSentences(impact), confirmLabel: "Move it anyway", onConfirm: () => setNights(changes, impact) })
            }
          />
        }
        badges={
          <>
            {view.route.isCurrent ? <Tag tone="board">current</Tag> : null}
            {view.route.tags.filter((t) => !(view.route.isCurrent && t === "current")).map((t) => (
              <Tag key={t} tone="board">
                {t}
              </Tag>
            ))}
          </>
        }
        meta={
          <>
            {/* The day to be at the airport: a booked flight out can leave the evening before the first night. */}
            <BoardStat label="Departs" value={shortDate(setOffDate(view.trip.startDate, view.stops[0]?.legs))} />
            <BoardStat label="Home" value={shortDate(view.checks.returnDate)} />
            <BoardStat label="Nights" value={view.checks.totalNights} />
            <BoardStat label="Stops" value={view.stops.length} className="max-sm:hidden" />
            {view.stops.length ? (
              <BoardStat
                label="Per person"
                value={
                  <button
                    type="button"
                    className="underline decoration-amber-soft/40 underline-offset-4 hover:decoration-amber"
                    onClick={() => jumpTo("trip-cost")}
                    title="What the trip will cost"
                    aria-label={`≈${roughCad(estimate.perPerson.total)} per person: what the trip will cost`}
                    data-testid="header-cost"
                  >
                    ≈{roughCad(estimate.perPerson.total)}
                  </button>
                }
              />
            ) : null}
            {china?.entries.length ? (
              <BoardStat
                label="China days"
                hint={`Days in China on each visit, of the ${china.limitDays} ${china.kind === "visa-free" ? "you can stay without a visa" : "the visa allows"}`}
                value={china.entries.map((e) => `${e.days} of ${china.limitDays}`).join(" · ")}
                className="max-sm:hidden"
              />
            ) : null}
            {toLookAt ? (
              <BoardStat
                label="Checks"
                value={
                  <button
                    type="button"
                    className="underline decoration-amber-soft/40 underline-offset-4 hover:decoration-amber"
                    onClick={() => jumpTo("side-checks")}
                    title="Things the checks found on this route"
                    aria-label={`Checks: ${toLookAt} to look at`}
                    data-testid="header-checks"
                  >
                    {toLookAt} to look at
                  </button>
                }
              />
            ) : null}
          </>
        }
        actions={
          <>
            {canEdit && view.stops.length > 2 ? (
              <button
                type="button"
                className={BOARD_LINK}
                data-testid="jump-add-stop"
                onClick={() => {
                  // The box is at the foot of the stop list, a long scroll away on a big route.
                  const input = document.getElementById("add-stop-search");
                  input?.scrollIntoView({ behavior: "smooth", block: "center" });
                  setTimeout(() => input?.focus({ preventScroll: true }), 350);
                }}
              >
                {/* Not "Add stop": that is the name of the form's own button, and two buttons with one name that do
                    different things can't be told apart by a screen reader (or by a test). */}
                + Add a stop
              </button>
            ) : null}
            {/* On a phone four buttons took two rows of the first screen: the ones used now and then go in one menu. */}
            {/* Share → Public link (feature 13): a read-only page anyone can open and copy. Not for the read-only demo. */}
            {!me?.isDemo ? (
              <button type="button" className={BOARD_LINK} onClick={() => setSharing(true)} data-testid="share-route">
                Share
              </button>
            ) : null}
            <span className="contents max-sm:hidden">
              <Link href={`/trips/${view.trip.id}/itinerary?route=${routeId}`} className={BOARD_LINK}>
                Day by day
              </Link>
              {shape === "tour" ? (
                <>
                  <Link href={`/trips/${view.trip.id}/compare?a=${routeId}`} className={BOARD_LINK}>
                    Compare
                  </Link>
                  <Link href={`/trips/${view.trip.id}/graph?scope=route&route=${routeId}`} className={BOARD_LINK}>
                    View as graph
                  </Link>
                </>
              ) : null}
              <button type="button" className={BOARD_LINK} onClick={() => setHistory(true)} data-testid="open-history">
                History
              </button>
              <ActionMenu label="Export" text="Export" onBoard actions={exports} />
            </span>
            <span className="sm:hidden">
              <ActionMenu
                label="More for this route"
                text="More"
                onBoard
                actions={[
                  { label: "Day by day", onSelect: () => router.push(`/trips/${view.trip.id}/itinerary?route=${routeId}`) },
                  ...(shape === "tour"
                    ? [
                        { label: "Compare with another route", onSelect: () => router.push(`/trips/${view.trip.id}/compare?a=${routeId}`) },
                        { label: "View as a graph", onSelect: () => router.push(`/trips/${view.trip.id}/graph?scope=route&route=${routeId}`) },
                      ]
                    : []),
                  { label: "History of changes by Gadaboo", onSelect: () => setHistory(true) },
                  ...exports.map((e) => ({ ...e, label: `Export ${e.label.charAt(0).toLowerCase()}${e.label.slice(1)}` })),
                ]}
              />
            </span>
          </>
        }
      />
      {ring && view.stops.length ? (
        <div className="stop-ring-band">
          <div className="mx-auto max-w-6xl px-4 pb-10 pt-4 sm:px-6">
            {prompt.asking ? (
              <div className="mx-auto mb-4 max-w-2xl">
                <BookedPrompt item={prompt.asking} onYes={() => markBooked(prompt.asking!)} onNo={prompt.dismiss} />
              </div>
            ) : null}
            <DndContext sensors={sensors}>
              <SortableContext items={ids}>
                <StopCarousel
                  stops={view.stops.map((s) => ({ id: s.id, code: s.city.code, name: s.city.name }))}
                  activeId={ringStop}
                  onActive={setRingStop}
                  render={(i) => stopCard(view.stops[i]!, i, true)}
                />
              </SortableContext>
            </DndContext>
            <div className="mt-6 flex justify-center">
              <button
                type="button"
                onClick={toggleRing}
                className="rounded-full border border-white/20 px-3 py-1 text-xs font-medium text-white/70 hover:border-white/50 hover:text-white"
                data-testid="stop-view-toggle"
              >
                Show all stops as a list
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {/* Two columns when the page itself is wide enough, not the window: with the menu open, a 1024px laptop
          leaves 770px here, and a summary column beside the stops squeezed each stop into 360px. The wrapper holds
          only the page's own content; the drawers and dialogs are outside it on purpose (a container would trap
          anything fixed to the screen). */}
      <div className="@container">
        <main className="mx-auto grid max-w-6xl grid-cols-1 gap-5 px-4 py-5 sm:px-6 @[56rem]:grid-cols-[minmax(0,1fr)_340px]">
          <section className="min-w-0 space-y-3" aria-label="Stops">
            {/* In one column the summary is a long way below the stops: say what is down there and go to it. */}
            {view.stops.length ? <JumpLinks label="Jump to the route summary" lead="Below the stops:" className="@[56rem]:hidden" version={view.route.version} /> : null}
            {view.route.isCurrent ? <FlightNotices tripId={view.trip.id} /> : null}
            {!canEdit ? (
              <p className="rounded-lg border border-line bg-card px-3 py-2 text-sm text-ink-soft">
                {me?.isDemo
                  ? "This is a sample trip in the read-only demo: look around as much as you like. Sign out and sign in to plan your own."
                  : "You're a viewer on this trip: you can vote and comment on activities, but not change the route."}
              </p>
            ) : null}
            {prompt.asking && !ring ? <BookedPrompt item={prompt.asking} onYes={() => markBooked(prompt.asking!)} onNo={prompt.dismiss} /> : null}
            {view.stops.length > 1 && !ring ? (
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={toggleRing}
                  className="rounded-lg border border-line bg-card px-2.5 py-1 text-xs font-medium text-ink-soft hover:text-ink"
                  data-testid="stop-view-toggle"
                >
                  Carousel view
                </button>
                <button
                  onClick={toggleCompact}
                  aria-pressed={compact}
                  className="rounded-lg border border-line bg-card px-2.5 py-1 text-xs font-medium text-ink-soft hover:text-ink"
                  data-testid="compact-toggle"
                >
                  {compact ? "Show full stops" : "Compact view"}
                </button>
              </div>
            ) : null}
            {ring ? null : (
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragOver={onDragOver}
              onDragEnd={onDragEnd}
              onDragCancel={() => setDragHint(null)}
            >
              <SortableContext items={ids} strategy={verticalListSortingStrategy}>
                {dragHint ? (
                  <p
                    className={`sticky top-2 z-20 rounded-lg px-3 py-2 text-xs font-medium shadow-lg ${dragHint.startsWith("Dropping here moves") ? "bg-err text-on-err" : "bg-ok text-on-ok"}`}
                    role="status"
                    aria-live="polite"
                    data-testid="drag-hint"
                  >
                    {dragHint}
                  </p>
                ) : null}
                <ol className="space-y-3">
                  {view.stops.map((stop, i) => stopCard(stop, i))}
                </ol>
              </SortableContext>
            </DndContext>
            )}
            {view.stops.length === 0 ? (
              <p className="rounded-2xl border border-line bg-card px-4 py-6 text-center text-sm text-ink-soft">
                No stops yet. Add the first city below and I&apos;ll work out the dates as you go.
              </p>
            ) : null}
            <div id="home-card" className="scroll-mt-4">
              <HomeCard
                view={view}
                pin={anchors.anchors.find((a) => a.stopId === HOME)}
                canEdit={canEdit}
                pricesOn={flightPrices.data?.enabled === true}
                openNew={openLeg?.stopId === HOME ? openLeg.n : undefined}
                onSearch={() => prompt.opened({ kind: "home", title: "Flight home", reasons: [], date: view.checks.returnDate, score: 0 })}
                issues={issues.get(HOME)?.map(({ check, fixes }) => (
                  <IssueStrip key={check.id} check={check} fixes={fixes} canEdit={canEdit} pending={edit.isPending} onFix={(f) => setNights(f.changes, f.impact)} />
                ))}
              />
            </div>
            {canEdit ? (
              <AddStop
                stops={view.stops}
                latestReturn={view.trip.latestReturn}
                pending={edit.isPending}
                plan={planAdd}
                onAdd={(input, tradeChanges) => edit.mutate({ kind: "addStop", body: { ...input, ...(tradeChanges?.length ? { alsoNights: tradeChanges } : {}) } })}
              />
            ) : null}
            <ChangeBar change={bar} depth={stack.length} onDismiss={() => setNotice(null)} />
          </section>

          <aside
            className="space-y-4 @[56rem]:sticky @[56rem]:top-4 @[56rem]:max-h-[calc(100dvh-2rem)] @[56rem]:self-start @[56rem]:overflow-y-auto @[56rem]:pb-1"
            aria-label="Route summary"
          >
            {/* Beside the stops this column scrolls in its own box, and it is four screens long: the links stay at
                its top so Checks and Cost are one tap away instead of a scroll inside a scroll. */}
            <JumpLinks
              label="Sections of the route summary"
              className="hidden bg-paper pb-1 @[56rem]:sticky @[56rem]:top-0 @[56rem]:z-10 @[56rem]:flex"
              version={view.route.version}
            />
            <div id="side-map" className="scroll-mt-12">
              <MapOrLine view={view} pinned={new Set(anchors.anchors.filter((a) => a.strength === "booked").map((a) => a.stopId))} />
            </div>
            <BetterOrder view={view} rules={rules} home={home} canEdit={canEdit} onApply={(ids, label) => reorderTo(ids, label)} />
            <div id="side-next" className="scroll-mt-12 empty:hidden">
              <NextToBook items={nextItems} view={view} homeCity={homeCity} canEdit={canEdit} onSearch={prompt.opened} onMark={markBooked} />
            </div>
            <div id="side-checks" className="scroll-mt-12">
              <ChecksPanel view={view} estimate={estimate} />
            </div>
            <div id="trip-cost" className="scroll-mt-12">
              <BudgetPanel view={view} estimate={estimate} style={style} onStyle={changeStyle} saves={view.role === "owner"} />
            </div>
            <div id="side-money" className="scroll-mt-12 empty:hidden">
              <BudgetFlow
                view={view}
                estimate={estimate}
                rules={rules}
                home={home}
                canSetTarget={view.role === "owner"}
                canEdit={canEdit}
                onTarget={(budgetPerPerson) =>
                  void api(`/trips/${view.trip.id}`, { method: "PATCH", body: { budgetPerPerson } })
                    .then(() => {
                      void qc.invalidateQueries({ queryKey: ["route", routeId] });
                      void qc.invalidateQueries({ queryKey: ["trip", view.trip.id] });
                      toast(budgetPerPerson == null ? "Budget cleared" : `Budget set to $${budgetPerPerson} per person`, "ok");
                    })
                    .catch((e: Error) => toast(e.message, "error"))
                }
                onFix={(changes) => setNights(changes, editImpact(start, rules, withNights(rules, changes), home))}
              />
            </div>
          </aside>
        </main>
      </div>
      {hotelDrawer ? (
        <HotelDrawer
          routeId={routeId}
          tripId={view.trip.id}
          stop={hotelDrawer}
          canEdit={canEdit}
          canVote={true}
          onClose={() => setHotelStop(null)}
        />
      ) : null}
      {guard ? <GuardDialog guard={guard} onCancel={() => setGuard(null)} /> : null}
      {history ? <ChangeHistory tripId={view.trip.id} onClose={() => setHistory(false)} /> : null}
      <ChangeNotices tripId={view.trip.id} canUndo={canEdit} onSee={() => setHistory(true)} />
      {sharing ? <ShareSheet routeId={routeId} onClose={() => setSharing(false)} /> : null}
      {drawer ? (
        <ActivityDrawer
          routeId={routeId}
          tripId={view.trip.id}
          stop={drawer}
          canEdit={canEdit}
          canVote={true}
          onClose={() => setDrawerStop(null)}
        />
      ) : null}
    </>
  );
}

function RouteScreen({ tripId, routeId }: { tripId: string; routeId: string }) {
  const route = useRoute(routeId);
  if (route.isPending) return <RouteSkeleton />;
  if (route.error) {
    // A route that is gone usually still has its trip: that is the nearest way back.
    return <ScreenError error={route.error} what="route" back={{ href: `/trips/${tripId}`, label: "Back to the trip" }} onRetry={() => void route.refetch()} />;
  }
  return <Editor view={route.data} />;
}

export default function RoutePage() {
  const { tripId, routeId } = useParams<{ tripId: string; routeId: string }>();
  return (
    <RequireAuth>
      <RouteScreen tripId={tripId} routeId={routeId} />
    </RequireAuth>
  );
}
