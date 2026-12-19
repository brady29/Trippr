"use client";

import { OfflineBanner, OfflineManager } from "./offline";
import { GuestBanner, SignUpSheet, openSignUp } from "./guest";
import { useConfirm } from "./confirm";
import type { RouteSummary } from "@gadaboo/contracts";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ComponentType, type ReactNode, type SVGProps } from "react";
import { navActive } from "@/lib/hubs";
import { useAuth } from "@/lib/auth";
import { useChatUnread } from "@/lib/chat";
import { unreadLabel } from "@gadaboo/contracts";
import { movesBetweenPlaces, tripShape } from "@gadaboo/rules";
import { useTripLive } from "@/lib/live";
import { localToday } from "@/lib/local-date";
import { useTrip, useTrips } from "@/lib/queries";
import { routeHref, tripContext, tripTile } from "@/lib/routes";
import { applyTheme, readTheme, type ThemeChoice } from "@/lib/theme";
import { Wordmark } from "./brand";
import { cameraHref, tripIsOn } from "@/lib/camera";
import { onAppLink, onNativeNotificationTap } from "@/lib/native";
import { BellIcon, CameraIcon, CardsIcon, ChatIcon, CheckIcon, CompassIcon, DatabaseIcon, DownIcon, HomeIcon, InboxIcon, InfoIcon, LogOutIcon, MonitorIcon, MoonIcon, PanelIcon, SuitcaseIcon, SunIcon, TicketIcon } from "./icons";

// The Gadaboo agent panel (and its streaming code) loads only when someone opens it.
const AssistantPanel = dynamic(() => import("./assistant-panel"), { ssr: false });
const ChatPanel = dynamic(() => import("./chat-panel").then((m) => m.ChatPanel), { ssr: false });

type Icon = ComponentType<SVGProps<SVGSVGElement>>;

const FOLD_KEY = "trippr.nav";
const SECTIONS_KEY = "trippr.nav.sections";
const PHONE = "(max-width: 767px)";

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");

/**
 * Open (icons and labels) or folded (icons only). On a laptop the choice is
 * remembered; on a phone the menu starts folded and slides out over the page.
 */
function useFold() {
  const [phone, setPhone] = useState(false);
  const [open, setOpen] = useState(true);
  useEffect(() => {
    const mq = window.matchMedia(PHONE);
    const sync = () => {
      setPhone(mq.matches);
      if (mq.matches) {
        setOpen(false);
        return;
      }
      let saved: string | null = null;
      try {
        saved = localStorage.getItem(FOLD_KEY);
      } catch {
        // Storage can be blocked; fall back to open.
      }
      setOpen(saved !== "in");
    };
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  const set = useCallback((next: boolean) => {
    setOpen(next);
    if (window.matchMedia(PHONE).matches) return;
    try {
      localStorage.setItem(FOLD_KEY, next ? "out" : "in");
    } catch {
      // Not remembered this time.
    }
  }, []);
  return { phone, open, set };
}

/** A small menu that opens beside its button; fixed so the scrolling sidebar can't clip it. */
function Popover({
  anchor,
  onClose,
  label,
  children,
  align = "top",
}: {
  anchor: HTMLElement | null;
  onClose: () => void;
  label: string;
  children: ReactNode;
  align?: "top" | "bottom";
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number } | null>(null);
  useEffect(() => {
    if (!anchor) return;
    const r = anchor.getBoundingClientRect();
    const left = Math.min(r.right + 8, window.innerWidth - 272);
    setPos(align === "top" ? { left, top: Math.max(8, r.top) } : { left, bottom: Math.max(8, window.innerHeight - r.bottom) });
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
        anchor.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [anchor, align, onClose]);
  if (!pos) return null;
  return (
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      // It opens to the right of its button, so it grows out of that side.
      style={{ ...pos, ["--grow-from" as string]: align === "top" ? "top left" : "bottom left" }}
      className="grow-in fixed z-50 max-h-[80dvh] w-64 overflow-y-auto rounded-xl border border-board-3 bg-board-2 p-1.5 text-sm text-amber-soft shadow-2xl"
    >
      {children}
    </div>
  );
}

function MenuHeading({ children }: { children: ReactNode }) {
  return <div className="px-2.5 pb-1 pt-3 text-xs text-amber-soft">{children}</div>;
}

function MenuLink({ href, children, active, onPick }: { href: string; children: ReactNode; active?: boolean; onPick: () => void }) {
  return (
    <Link
      href={href}
      role="menuitem"
      onClick={onPick}
      className={`flex items-center gap-2 rounded-lg px-2.5 py-2 ${active ? "text-amber" : "hover:bg-board-3 hover:text-amber"}`}
    >
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {active ? <CheckIcon className="h-4 w-4 shrink-0 text-accent" /> : null}
    </Link>
  );
}

/** Trip and route in one switcher at the top of the menu. */
function TripSwitcher({ open, tripId, routeId }: { open: boolean; tripId: string; routeId?: string }) {
  const trip = useTrip(tripId);
  const trips = useTrips();
  const btn = useRef<HTMLButtonElement>(null);
  const [show, setShow] = useState(false);
  const close = useCallback(() => setShow(false), []);
  const name = trip.data?.trip.name ?? "Trip";
  const route = selectedRoute(trip.data?.routes, routeId);
  // Archived trips stay out of the switcher, except the one that is open.
  const others = (trips.data ?? []).filter((t) => !t.archivedAt || t.id === tripId);
  return (
    <>
      <button
        ref={btn}
        onClick={() => setShow((s) => !s)}
        aria-haspopup="menu"
        aria-expanded={show}
        aria-label={open ? undefined : `Trip: ${name}${route ? `, route ${route.name}` : ""}`}
        title={open ? undefined : `${name}${route ? ` · ${route.name}` : ""}`}
        data-testid="trip-switcher"
        className={`flex w-full items-center gap-2.5 rounded-lg border border-board-3 bg-board-2 text-left hover:border-amber-soft/40 ${open ? "p-1.5 pr-2" : "justify-center p-1"}`}
      >
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-board-3 font-mono text-[10px] font-semibold text-amber">{tripTile(name)}</span>
        {open ? (
          <>
            <span className="grid min-w-0 flex-1 leading-tight">
              <span className="truncate font-semibold text-amber">{name}</span>
              <span className="truncate text-xs text-amber-soft/70">{route ? route.name : "No routes yet"}</span>
            </span>
            <DownIcon className="h-4 w-4 shrink-0 text-amber-soft/70" />
          </>
        ) : null}
      </button>
      {show ? (
        <Popover anchor={btn.current} onClose={close} label="Switch trip or route">
          {trip.data?.routes.length ? (
            <>
              <MenuHeading>Routes in {name}</MenuHeading>
              {trip.data.routes.map((r) => (
                <MenuLink key={r.id} href={routeHref(tripId, r.id)} active={r.id === route?.id} onPick={close}>
                  {r.name}
                  {r.isCurrent ? <span className="ml-1.5 text-xs text-amber-soft/70">current</span> : null}
                </MenuLink>
              ))}
            </>
          ) : null}
          {others.length > 1 ? (
            <>
              <MenuHeading>Trips</MenuHeading>
              {others.map((t) => (
                <MenuLink key={t.id} href={`/trips/${t.id}`} active={t.id === tripId} onPick={close}>
                  {t.name}
                </MenuLink>
              ))}
            </>
          ) : null}
          <div className="my-1 h-px bg-board-3" />
          <MenuLink href="/" onPick={close}>
            All trips
          </MenuLink>
        </Popover>
      ) : null}
    </>
  );
}

/** The route the menu points at: the one open now, else the trip's current route. */
function selectedRoute(routes: RouteSummary[] | undefined, routeId?: string) {
  if (!routes?.length) return undefined;
  return routes.find((r) => r.id === routeId) ?? routes.find((r) => r.isCurrent) ?? routes[0];
}

const ROW = "flex items-center rounded-lg text-sm transition-colors";
// The page you are on: a raised grey tile with an orange edge, the words in white.
const ROW_ON = "bg-board-3 font-medium text-amber shadow-[inset_3px_0_0_var(--color-accent)]";
const ROW_OFF = "text-amber-soft hover:bg-board-2 hover:text-amber";

interface NavEntry {
  href: string;
  label: string;
  active: boolean;
}

interface NavSection {
  id: string;
  label: string;
  icon: Icon;
  items: NavEntry[];
}

/** A page that sits in the menu on its own: its name when the menu is open, its icon when folded. */
function NavItem({ href, icon: Icon, label, active, open }: NavEntry & { icon: Icon; open: boolean }) {
  return (
    <Link
      href={href}
      aria-label={open ? undefined : label}
      title={open ? undefined : label}
      aria-current={active ? "page" : undefined}
      className={`${ROW} h-9 ${open ? "px-2.5" : "justify-center"} ${active ? ROW_ON : ROW_OFF}`}
    >
      {open ? <span className="min-w-0 flex-1 truncate">{label}</span> : <Icon className="h-[18px] w-[18px] shrink-0" />}
    </Link>
  );
}

/**
 * A group of pages. In the open menu it is a dropdown: its name, and its pages
 * under it when shown. In the folded menu it is one icon whose pages open beside it.
 */
function NavGroup({ section, open, shown, onToggle }: { section: NavSection; open: boolean; shown: boolean; onToggle: () => void }) {
  const btn = useRef<HTMLButtonElement>(null);
  const [fly, setFly] = useState(false);
  const close = useCallback(() => setFly(false), []);
  const here = section.items.some((i) => i.active);
  const listId = `nav-${section.id}-pages`;
  if (!open) {
    const Icon = section.icon;
    return (
      <>
        <button
          ref={btn}
          onClick={() => setFly((s) => !s)}
          aria-haspopup="menu"
          aria-expanded={fly}
          aria-label={section.label}
          title={section.label}
          data-testid={`nav-${section.id}`}
          className={`${ROW} h-9 w-full justify-center ${here ? ROW_ON : ROW_OFF}`}
        >
          <Icon className="h-[18px] w-[18px] shrink-0" />
        </button>
        {fly ? (
          <Popover anchor={btn.current} onClose={close} label={section.label}>
            <MenuHeading>{section.label}</MenuHeading>
            {section.items.map((i) => (
              <MenuLink key={i.label} href={i.href} active={i.active} onPick={close}>
                {i.label}
              </MenuLink>
            ))}
          </Popover>
        ) : null}
      </>
    );
  }
  return (
    <div className="grid gap-0.5">
      <button
        onClick={onToggle}
        aria-expanded={shown}
        aria-controls={shown ? listId : undefined}
        data-testid={`nav-${section.id}`}
        className={`${ROW} h-9 w-full gap-2 px-2.5 text-left font-medium hover:bg-board-2 hover:text-amber ${here && !shown ? "text-amber" : "text-amber-soft"}`}
      >
        <span className="min-w-0 flex-1 truncate">{section.label}</span>
        <DownIcon className={`h-4 w-4 shrink-0 text-amber-soft/70 transition-transform duration-150 ${shown ? "" : "-rotate-90"}`} />
      </button>
      {shown ? (
        <div id={listId} className="ml-2.5 grid gap-0.5 border-l border-board-3 pl-1.5">
          {section.items.map((i) => (
            <Link key={i.label} href={i.href} aria-current={i.active ? "page" : undefined} className={`${ROW} h-8 px-2.5 ${i.active ? ROW_ON : ROW_OFF}`}>
              <span className="min-w-0 flex-1 truncate">{i.label}</span>
            </Link>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Which dropdowns are showing their pages. Overview starts shown and the rest
 * closed; a choice is remembered on this device, and arriving on a page always
 * shows the dropdown it is in.
 */
function useSections(activeId: string | undefined) {
  const [shown, setShown] = useState<Record<string, boolean>>({ overview: true });
  useEffect(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(SECTIONS_KEY) ?? "null");
      if (saved && typeof saved === "object") setShown((s) => ({ ...s, ...(saved as Record<string, boolean>) }));
    } catch {
      // Storage can be blocked or hold something else; keep the defaults.
    }
  }, []);
  useEffect(() => {
    if (activeId) setShown((s) => (s[activeId] ? s : { ...s, [activeId]: true }));
  }, [activeId]);
  const toggle = (id: string) => {
    const next = { ...shown, [id]: !shown[id] };
    setShown(next);
    try {
      localStorage.setItem(SECTIONS_KEY, JSON.stringify(next));
    } catch {
      // Not remembered this time.
    }
  };
  return { shown, toggle };
}

function TripLinks({ tripId, routeId, path, open }: { tripId: string; routeId?: string; path: string; open: boolean }) {
  const trip = useTrip(tripId);
  const base = `/trips/${tripId}`;
  const route = selectedRoute(trip.data?.routes, routeId);
  const at = (seg: string) => navActive(path, base, seg);
  const page = (seg: string, label: string): NavEntry => ({ href: `${base}/${seg}`, label, active: at(seg) });
  // A stay or a day trip is about the days, not moving between cities: the plan day by day comes first, and the
  // tools for comparing routes and finding paths between cities are left out.
  const tour = movesBetweenPlaces(tripShape(trip.data?.trip));
  const overview: NavSection = {
    id: "overview",
    label: "Overview",
    icon: HomeIcon,
    items: tour
      ? [{ href: base, label: "Home", active: path === base }, { href: route ? routeHref(tripId, route.id) : base, label: "Route", active: at("routes") }, page("map", "Map")]
      : [
          { href: base, label: "Home", active: path === base },
          page("itinerary", "Day by day"),
          { href: route ? routeHref(tripId, route.id) : base, label: "The plan", active: at("routes") },
          page("map", "Map"),
        ],
  };
  const bookings: NavSection = {
    id: "bookings",
    label: "Bookings",
    icon: TicketIcon,
    items: [page("bookings", "Booked"), page("to-book", "To book"), page("expenses", "Expenses")],
  };
  const explore: NavSection = {
    id: "explore",
    label: "Explore",
    icon: CompassIcon,
    items: tour
      ? [page("library", "Activities"), page("inbox", "Inbox"), page("compare", "Compare routes"), page("paths", "Find a path"), page("graph", "Graph")]
      : [page("library", "Activities"), page("inbox", "Inbox")],
  };
  const sections = [overview, bookings, explore];
  // The camera (feature 8) sits in the menu while the trip is on: from its start to the current route's return.
  const today = localToday();
  const onTrip = tripIsOn(trip.data?.trip.startDate, route?.returnDate, today);
  const { shown, toggle } = useSections(sections.find((s) => s.items.some((i) => i.active))?.id);
  const group = (s: NavSection) => <NavGroup section={s} open={open} shown={Boolean(shown[s.id])} onToggle={() => toggle(s.id)} />;
  return (
    <nav aria-label="Trip" className="grid gap-1">
      {group(overview)}
      <NavItem {...page("swipe", "Gadaboo Taste")} icon={CardsIcon} open={open} />
      <ChatLink tripId={tripId} active={at("chat")} open={open} />
      {onTrip ? <NavItem href={cameraHref(tripId)} label="Camera" active={path === "/camera"} icon={CameraIcon} open={open} /> : null}
      {group(bookings)}
      {group(explore)}
    </nav>
  );
}

/**
 * The Chat tab (feature 7), with how many messages I haven't read; hidden when chat is off. On phones it opens the
 * full-screen chat page; on wide screens a panel beside the page, so the route stays in view.
 */
function ChatLink({ tripId, active, open }: { tripId: string; active: boolean; open: boolean }) {
  const { data } = useChatUnread(tripId);
  const [docked, setDocked] = useState(false);
  if (!data?.enabled) return null;
  const unread = active || docked ? 0 : data.unread;
  const label = unread ? `Chat, ${unread} unread` : "Chat";
  return (
    <>
      <Link
        href={`/trips/${tripId}/chat`}
        aria-label={open ? undefined : label}
        title={open ? undefined : label}
        aria-current={active ? "page" : undefined}
        data-testid="nav-chat"
        onClick={(e) => {
          if (active || e.metaKey || e.ctrlKey || !window.matchMedia("(min-width: 1024px)").matches) return;
          e.preventDefault();
          setDocked((d) => !d);
        }}
        className={`${ROW} relative h-9 ${open ? "px-2.5" : "justify-center"} ${active || docked ? ROW_ON : ROW_OFF}`}
      >
        {open ? <span className="min-w-0 flex-1 truncate">Chat</span> : <ChatIcon className="h-[18px] w-[18px] shrink-0" />}
        {unread ? (
          <span
            className={`grid min-w-[18px] place-items-center rounded-full bg-err px-1 text-[10px] font-semibold leading-[18px] text-white ${open ? "" : "absolute right-0.5 top-0.5"}`}
            data-testid="chat-unread"
          >
            {unreadLabel(unread)}
          </span>
        ) : null}
      </Link>
      {docked && !active ? (
        <aside className="fixed bottom-0 right-0 top-0 z-40 hidden w-[400px] border-l border-line shadow-2xl lg:block" data-testid="chat-dock">
          <ChatPanel tripId={tripId} onClose={() => setDocked(false)} />
        </aside>
      ) : null}
    </>
  );
}

/** Who else has this trip open right now. */
function Presence({ tripId, open }: { tripId: string; open: boolean }) {
  const { me } = useAuth();
  const { present, connected } = useTripLive(tripId);
  if (!connected) return null;
  const others = present.filter((p) => p.id !== me?.id);
  const names = others.map((p) => p.name).join(", ");
  return (
    <div
      className={`flex items-center gap-2 text-xs text-amber-soft/80 ${open ? "px-2.5" : "justify-center"}`}
      data-testid="presence"
      title={others.length ? `Also here: ${names}` : "Live: you'll see the group's changes as they happen"}
    >
      <span className="relative flex h-2 w-2 shrink-0">
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-ok opacity-60" />
        <span className="relative inline-flex h-2 w-2 rounded-full bg-ok" />
      </span>
      <span className="sr-only">Live updates on.</span>
      {others.length && open ? (
        <span className="flex -space-x-1.5" aria-label={`Also here: ${names}`}>
          {others.slice(0, 4).map((p) => (
            <span
              key={p.id}
              className="grid h-6 w-6 place-items-center rounded-full bg-amber-soft font-mono text-[10px] font-semibold text-board ring-2 ring-board"
            >
              {initials(p.name)}
            </span>
          ))}
          {others.length > 4 ? (
            <span className="grid h-6 w-6 place-items-center rounded-full bg-board-3 text-[10px] ring-2 ring-board">+{others.length - 4}</span>
          ) : null}
        </span>
      ) : null}
      {open ? <span>{others.length ? "here now" : "Live"}</span> : others.length ? <span aria-label={`${others.length} others here`}>{others.length}</span> : null}
    </div>
  );
}

function AskButton({ tripId, open }: { tripId: string; open: boolean }) {
  const [show, setShow] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  // Closing hands focus back to the button that opened it, not the page.
  const close = useCallback(() => {
    setShow(false);
    requestAnimationFrame(() => button.current?.focus());
  }, []);
  return (
    <>
      <button
        ref={button}
        onClick={() => setShow(true)}
        aria-haspopup="dialog"
        aria-label={open ? undefined : "Gadaboo agent"}
        title={open ? undefined : "Gadaboo agent"}
        data-testid="ask-button"
        className={`flex h-9 items-center gap-2.5 rounded-lg bg-amber font-semibold text-board transition-[background-color,translate] hover:-translate-y-px hover:bg-amber-soft active:translate-y-px ${open ? "px-2.5" : "justify-center"}`}
      >
        <ChatIcon className="h-[18px] w-[18px] shrink-0" />
        {open ? <span className="truncate">Gadaboo agent</span> : null}
      </button>
      {show ? <AssistantPanel tripId={tripId} onClose={close} /> : null}
    </>
  );
}

const THEMES: { id: ThemeChoice; label: string; icon: Icon }[] = [
  { id: "light", label: "Day", icon: SunIcon },
  { id: "dark", label: "Night", icon: MoonIcon },
  { id: "system", label: "Auto", icon: MonitorIcon },
];

function AccountMenu({ open }: { open: boolean }) {
  const { me, signOut, isGuest } = useAuth();
  const confirm = useConfirm();
  const btn = useRef<HTMLButtonElement>(null);
  const [show, setShow] = useState(false);
  const [theme, setTheme] = useState<ThemeChoice>("system");
  const close = useCallback(() => setShow(false), []);
  useEffect(() => setTheme(readTheme()), []);
  if (!me) return null;
  return (
    <>
      <button
        ref={btn}
        onClick={() => setShow((s) => !s)}
        aria-haspopup="menu"
        aria-expanded={show}
        aria-label={open ? undefined : `Account: ${me.name}`}
        title={open ? undefined : me.name}
        data-testid="account-menu"
        className={`flex h-10 w-full items-center gap-2.5 rounded-lg text-left hover:bg-board-2 ${open ? "px-1.5" : "justify-center"}`}
      >
        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-board-3 font-mono text-[10px] font-semibold text-amber">{initials(me.name)}</span>
        {open ? (
          <>
            <span className="min-w-0 flex-1 truncate text-sm text-amber-soft">{me.name}</span>
            {me.isDemo ? <span className="rounded-full border border-amber/40 px-1.5 text-[10px] text-amber">demo</span> : null}
          </>
        ) : null}
      </button>
      {show ? (
        <Popover anchor={btn.current} onClose={close} label="Account" align="bottom">
          <div className="px-2.5 py-2">
            <div className="truncate font-medium text-amber">{me.name}</div>
            {me.isDemo ? <div className="text-xs text-amber-soft/70">Demo account, read-only</div> : null}
            {isGuest ? <div className="text-xs text-amber-soft/70">Guest on this device</div> : null}
          </div>
          {isGuest ? (
            <button
              role="menuitem"
              onClick={() => {
                close();
                openSignUp();
              }}
              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left font-medium text-amber hover:bg-board-3"
            >
              Sign up to keep your trips
            </button>
          ) : null}
          <MenuHeading>Appearance</MenuHeading>
          <div className="mx-1.5 mb-1 grid grid-cols-3 gap-1 rounded-lg bg-board p-1" role="group" aria-label="Appearance">
            {THEMES.map(({ id, label, icon: I }) => (
              <button
                key={id}
                aria-pressed={theme === id}
                onClick={() => {
                  applyTheme(id);
                  setTheme(id);
                }}
                className={`flex flex-col items-center gap-0.5 rounded-md py-1.5 text-[11px] ${theme === id ? "bg-board-3 text-amber" : "hover:text-amber"}`}
              >
                <I className="h-4 w-4" />
                {label}
              </button>
            ))}
          </div>
          <div className="my-1 h-px bg-board-3" />
          {/* Each trip has its own inbox now; the personal one stays for those who had an address before. */}
          {me?.username ? (
            <Link href="/inbox" role="menuitem" onClick={close} className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 hover:bg-board-3 hover:text-amber">
              <InboxIcon className="h-4 w-4" /> My email inbox
            </Link>
          ) : null}
          <Link href="/me" role="menuitem" onClick={close} className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 hover:bg-board-3 hover:text-amber">
            <BellIcon className="h-4 w-4" /> Notifications
          </Link>
          <Link href="/guide" role="menuitem" onClick={close} className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 hover:bg-board-3 hover:text-amber">
            <InfoIcon className="h-4 w-4" /> Quick guide
          </Link>
          <Link href="/data" role="menuitem" onClick={close} className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 hover:bg-board-3 hover:text-amber">
            <DatabaseIcon className="h-4 w-4" /> Data sources
          </Link>
          <button
            role="menuitem"
            onClick={async () => {
              close();
              // A guest's trips live only in this browser's session: signing out loses them.
              if (
                isGuest &&
                !(await confirm({
                  title: "Sign out and lose your trips?",
                  body: <p>You&apos;re a guest, so nothing is kept once you sign out. Sign up first to keep your trips.</p>,
                  confirmLabel: "Sign out",
                  danger: true,
                }))
              )
                return;
              void signOut();
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-board-3 hover:text-amber"
          >
            <LogOutIcon className="h-4 w-4" /> Sign out
          </button>
        </Popover>
      ) : null}
    </>
  );
}

function Sidebar({
  open,
  phone,
  onFold,
  path,
}: {
  open: boolean;
  phone: boolean;
  onFold: () => void;
  path: string;
}) {
  const { tripId: namedTrip, routeId } = tripContext(path);
  const { me } = useAuth();
  // An address that names a trip which isn't there (or isn't yours) gets the plain menu: the trip's own links
  // would each lead to another "not found".
  const named = useTrip(namedTrip ?? "");
  const status = named.error && "status" in named.error ? Number((named.error as { status: unknown }).status) : null;
  const tripId = status === 404 || status === 403 ? undefined : namedTrip;
  const size = phone
    ? `fixed inset-y-0 left-0 z-40 ${open ? "w-64 shadow-2xl" : "w-14"}`
    : // Sticky always makes its own stacking layer, so it needs a z-index for its menus to sit above the page.
      `sticky top-0 z-40 shrink-0 ${open ? "w-60" : "w-14"}`;
  return (
    <aside
      className={`${size} flex h-dvh flex-col gap-3 overflow-y-auto overflow-x-hidden border-r border-board-3 bg-board px-2 py-3 text-amber-soft transition-[width] duration-200 ease-out print:hidden`}
      aria-label="Main menu"
      data-testid="sidebar"
      data-fold={open ? "out" : "in"}
    >
      <div className={`flex items-center gap-2 ${open ? "justify-between" : "flex-col"}`}>
        <Link href="/" className="flex items-center px-1.5 text-xl text-amber" aria-label="Gadaboo, all trips">
          <Wordmark short={!open} />
        </Link>
        <button
          onClick={onFold}
          aria-label={open ? "Fold menu" : "Unfold menu"}
          aria-expanded={open}
          title={open ? "Fold menu" : "Unfold menu"}
          data-testid="fold-menu"
          className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-amber-soft hover:bg-board-3 hover:text-amber"
        >
          <PanelIcon className={`h-[18px] w-[18px] transition-transform duration-200 ${open ? "" : "-scale-x-100"}`} />
        </button>
      </div>

      {tripId ? (
        <>
          <TripSwitcher open={open} tripId={tripId} routeId={routeId} />
          <TripLinks tripId={tripId} routeId={routeId} path={path} open={open} />
        </>
      ) : (
        <nav aria-label="Gadaboo" className="grid gap-0.5">
          <NavItem href="/" icon={SuitcaseIcon} label="My trips" active={path === "/"} open={open} />
          {me?.username ? <NavItem href="/inbox" icon={InboxIcon} label="My email inbox" active={path.startsWith("/inbox")} open={open} /> : null}
          <NavItem href="/guide" icon={InfoIcon} label="Quick guide" active={path.startsWith("/guide")} open={open} />
          <NavItem href="/data" icon={DatabaseIcon} label="Data sources" active={path.startsWith("/data")} open={open} />
        </nav>
      )}

      <div className="mt-auto grid gap-2 pt-2">
        {tripId ? (
          <>
            <Presence tripId={tripId} open={open} />
            <AskButton tripId={tripId} open={open} />
          </>
        ) : null}
        <AccountMenu open={open} />
      </div>
    </aside>
  );
}

/** Logo only, for pages people can see before signing in. */
function PublicBar({ guess = false }: { guess?: boolean }) {
  return (
    <header className={`bg-board ${guess ? "auth-guess" : ""}`}>
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-2.5">
        <Link href="/" className="flex items-center text-xl text-amber">
          <Wordmark />
        </Link>
        <Link href="/guide" className="text-sm font-medium text-amber-soft underline-offset-4 hover:text-amber hover:underline">
          How it works
        </Link>
      </div>
    </header>
  );
}

/**
 * Every signed-in page sits beside one left menu: names only, with the pages
 * sorted into dropdowns. It folds to an icon rail (one icon per dropdown); on
 * phones the rail stays and the full menu slides out over the page.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const { status } = useAuth();
  const path = usePathname();
  const router = useRouter();
  // In the native app (feature 8): a tapped notification, or something shared into the app, opens its page here.
  useEffect(() => {
    const go = (to: string) => router.push(to);
    const stops = [onAppLink(go), onNativeNotificationTap(go)];
    return () => stops.forEach((stop) => stop());
  }, [router]);
  const fold = useFold();
  const { phone, set } = fold;

  // On a phone, following a link closes the menu.
  useEffect(() => {
    if (phone) set(false);
  }, [path, phone, set]);

  // Until the account is checked the page is drawn as for someone signed out (on the server too), with the bar kept
  // out of sight where this device may be signed in (see lib/session-hint.ts). The same tree both ways, so the page
  // isn't drawn again from scratch once the answer is "signed out".
  if (status === "loading" || status === "signedOut") {
    return (
      <>
        <PublicBar guess={status === "loading"} />
        {children}
      </>
    );
  }
  return (
    <div className="flex min-h-dvh">
      {/* First in the tab order: without it, a keyboard goes through the whole menu before reaching any page. */}
      <a
        href="#page"
        onClick={(e) => {
          e.preventDefault();
          const main = document.querySelector<HTMLElement>("main");
          if (!main) return;
          main.setAttribute("tabindex", "-1");
          main.focus({ preventScroll: true });
          main.scrollIntoView({ block: "start" });
        }}
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[80] focus:rounded-md focus:bg-amber focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-board focus:shadow-xl"
        data-testid="skip-link"
      >
        Skip to the page
      </a>
      <Sidebar open={fold.open} phone={phone} onFold={() => set(!fold.open)} path={path} />
      {phone && fold.open ? (
        <button aria-label="Close menu" className="stage-backdrop fixed inset-0 z-30 bg-board/50" onClick={() => set(false)} />
      ) : null}
      <div className={`min-w-0 flex-1 ${phone ? "pl-14 print:pl-0" : ""}`}>
        <OfflineBanner />
        <GuestBanner />
        <SignUpSheet />
        <OfflineManager />
        {children}
      </div>
    </div>
  );
}
