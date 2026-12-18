"use client";

import { TasteNudge } from "@/components/taste-quiz";
import type { Invite, Member, Role, RouteSummary, RouteView, TripDetail } from "@gadaboo/contracts";
import { hasRole } from "@gadaboo/contracts";
import { TRIP_SHAPES, TRIP_SHAPE_LABEL, homeTheWayItCame, movesBetweenPlaces, setOffDate, shortDate, tripShape, type TripShape } from "@gadaboo/rules";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState, type ReactNode } from "react";
import { roughCad } from "@/components/budget-panel";
import { useConfirm } from "@/components/confirm";
import { Photo } from "@/components/photo";
import { SaveOffline } from "@/components/save-offline";
import { ScreenError } from "@/components/screen-error";
import { BoardHeader, BoardStat, RequireAuth } from "@/components/shell";
import { mapHome, mapStops } from "@/lib/geo/stops";
import { NightMap, NightMapKey, type MapHome } from "@/components/night-map";
import { Timeline } from "@/components/timeline";
import { useToast } from "@/components/toast";
import { CheckIcon, CopyIcon } from "@/components/icons";
import { SwapIcon, usePulse } from "@/components/motion";
import { ActionMenu, Button, ButtonLink, ChecksBadge, ErrorNote, Input, Panel, Select, Spinner, Tag, type MenuAction } from "@/components/ui";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { routeCityCovers } from "@/lib/photo";
import { keys, useCitySearch, useCreateRoute, useRoute, useTrip } from "@/lib/queries";
import { routeHref } from "@/lib/routes";
import { CityField } from "@/components/city-field";
import { WriteItUp } from "@/components/guides";
import { PLANNER_NAME, useTripSetup } from "@/lib/setup";

function RouteTags({ route }: { route: RouteSummary }) {
  const tags = route.tags.filter((t) => !(route.isCurrent && t === "current"));
  if (!route.isCurrent && tags.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {route.isCurrent ? <Tag tone="dark">current</Tag> : null}
      {tags.map((t) => (
        <Tag key={t}>{t}</Tag>
      ))}
    </span>
  );
}

/** A labelled number; the label sits above it on wide screens and beside it on phones. */
function Cell({ label, children, testId }: { label: string; children: ReactNode; testId?: string }) {
  return (
    <div className="flex items-baseline gap-1.5 @[36rem]:block">
      <span className="text-xs text-ink-faint @[36rem]:hidden">{label}</span>
      <span className="font-mono text-sm" data-testid={testId}>
        {children}
      </span>
    </div>
  );
}

/** One route in the list: name, its stops, the numbers to compare it by, and its actions. */
function RouteRow({
  route,
  trip,
  selected,
  onSelect,
}: {
  route: RouteSummary;
  trip: TripDetail;
  selected: boolean;
  onSelect: (checked: boolean) => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const tripId = trip.trip.id;
  const canEdit = hasRole(trip.role, "editor");
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(route.name);
  const [tags, setTags] = useState(route.tags.join(", "));

  const refresh = () => qc.invalidateQueries({ queryKey: keys.trip(tripId) });
  const onError = (e: unknown) => toast(e instanceof Error ? e.message : "That didn't save", "error");

  const patch = useMutation({
    mutationFn: (body: { name?: string; tags?: string[]; isCurrent?: true }) =>
      api<RouteView>(`/routes/${route.id}`, { method: "PATCH", body: { ...body, version: route.version } }),
    onSuccess: (view) => {
      qc.setQueryData(keys.route(route.id), view);
      setEditing(false);
      void refresh();
    },
    onError: (e) => {
      onError(e);
      void refresh();
    },
  });
  const duplicate = useCreateRoute(tripId);
  const remove = useMutation({
    mutationFn: () => api(`/routes/${route.id}`, { method: "DELETE" }),
    onSuccess: () => void refresh(),
    onError,
  });

  const actions: MenuAction[] = canEdit
    ? [
        {
          label: "Duplicate",
          onSelect: () =>
            duplicate.mutate({ fromRouteId: route.id }, { onSuccess: (view) => toast(`Created "${view.route.name}"`, "ok"), onError }),
          disabled: duplicate.isPending,
        },
        ...(!route.isCurrent ? [{ label: "Set as current", onSelect: () => patch.mutate({ isCurrent: true }), disabled: patch.isPending }] : []),
        { label: "Rename or tag", onSelect: () => setEditing(true) },
        ...(trip.role === "owner"
          ? [
              {
                label: "Delete",
                danger: true,
                disabled: remove.isPending,
                onSelect: async () => {
                  const yes = await confirm({
                    title: `Delete "${route.name}"?`,
                    body: "Its stops, and the plans and tickets on them, go with it. This can't be undone.",
                    confirmLabel: "Delete route",
                    danger: true,
                  });
                  if (yes) remove.mutate();
                },
              },
            ]
          : []),
      ]
    : [];

  return (
    <li
      data-testid="route-card"
      className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-2 px-4 py-3.5 hover:bg-paper/60 @[36rem]:grid-cols-[auto_minmax(0,1fr)_3.5rem_4.25rem_5rem_7.25rem_2rem] @[36rem]:items-center"
    >
      {/* The label is the target: the box alone is 16px, with nothing beside it to tap instead. */}
      <label className="-m-2 grid cursor-pointer place-items-center p-2">
        <input
          type="checkbox"
          aria-label={`Select ${route.name} to compare`}
          checked={selected}
          onChange={(e) => onSelect(e.target.checked)}
          className="mt-1 h-4 w-4 accent-accent @[36rem]:mt-0"
        />
      </label>
      <div className="min-w-0">
        {editing ? (
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              patch.mutate({
                name: name.trim() || route.name,
                tags: tags
                  .split(",")
                  .map((t) => t.trim().toLowerCase())
                  .filter(Boolean),
              });
            }}
          >
            <Input aria-label="Route name" value={name} onChange={(e) => setName(e.target.value)} />
            <Input aria-label="Tags, comma separated" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="budget, older" />
            <div className="flex gap-2">
              <Button size="sm" type="submit" variant="primary" disabled={patch.isPending}>
                Save
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                Cancel
              </Button>
            </div>
          </form>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <Link href={routeHref(tripId, route.id)} className="font-semibold hover:underline">
                {route.name}
              </Link>
              <RouteTags route={route} />
            </div>
            <p className="mt-0.5 line-clamp-1 text-xs text-ink-soft" title={route.cities.join(" → ")}>
              {route.cities.join(" → ") || "No stops yet"}
            </p>
            {route.derivedFrom ? <p className="text-[11px] text-ink-faint">Duplicated from {route.derivedFrom.name}</p> : null}
          </>
        )}
      </div>
      <div className="col-start-3 row-start-1 @[36rem]:order-last @[36rem]:col-start-auto @[36rem]:row-start-auto">
        {actions.length ? (
          <ActionMenu label={`More actions for ${route.name}`} actions={actions} />
        ) : (
          <Link href={routeHref(tripId, route.id)} className="text-xs font-medium text-sky hover:underline @[36rem]:sr-only">
            Open
          </Link>
        )}
      </div>
      {/* In a narrow list these wrap under the name; in a wide one they become table columns. */}
      <div className="col-span-3 flex flex-wrap items-center gap-x-4 gap-y-1 pl-7 @[36rem]:col-span-1 @[36rem]:contents @[36rem]:pl-0">
        <Cell label="Nights">{route.totalNights}</Cell>
        <Cell label="Home">{shortDate(route.returnDate)}</Cell>
        <Cell label="Per person, about" testId="route-per-person">
          {roughCad(route.estimatePerPersonCad ?? route.perPersonCad)}
        </Cell>
        <div>
          <ChecksBadge level={route.checksLevel} />
        </div>
      </div>
    </li>
  );
}

/** Starts an empty route and opens it. */
function NewRouteButton({ tripId }: { tripId: string }) {
  const toast = useToast();
  const create = useCreateRoute(tripId);
  const make = () =>
    create.mutate(
      { name: "New route" },
      { onError: (e) => toast(e instanceof Error ? e.message : "I couldn't make the route. Try again.", "error") },
    );
  return (
    <Button onClick={make} disabled={create.isPending}>
      <span aria-hidden>+</span> New route
    </Button>
  );
}

/** The route the group is going with, up top: its timeline and the numbers that matter. */
/** The line under the map: nights and stops on a tour, nights in one place on a stay, just the day on a day trip. */
function routeCaption(shape: TripShape, route: RouteSummary): string {
  const nights = `${route.totalNights} night${route.totalNights === 1 ? "" : "s"}`;
  if (shape === "day" && route.totalNights === 0) return route.stopCount > 1 ? `A day out · ${route.stopCount} places` : "A day out";
  if (shape !== "tour" && route.stopCount <= 1) return nights;
  return `${nights} · ${route.stopCount} stop${route.stopCount === 1 ? "" : "s"}`;
}

function CurrentRoute({ trip, route }: { trip: TripDetail; route: RouteSummary }) {
  const view = useRoute(route.id);
  const shape = tripShape(trip.trip);
  const tour = movesBetweenPlaces(shape);
  const href = routeHref(trip.trip.id, route.id);
  const canEdit = hasRole(trip.role, "editor");
  // Where the map's opening scene starts: where the tickets say home is, else the trip's home city by name.
  const ticketHome = useMemo(() => (view.data ? mapHome(view.data) : null), [view.data]);
  const homeName = trip.trip.homeCity?.trim().toLowerCase() ?? "";
  const homeSearch = useCitySearch(ticketHome ? "" : (trip.trip.homeCity?.trim() ?? ""));
  const namedHome = homeName ? homeSearch.data?.find((c) => c.code.toLowerCase() === homeName || c.name.toLowerCase() === homeName) : undefined;
  const home = useMemo<MapHome | null>(
    () =>
      ticketHome ??
      (namedHome
        ? { code: namedHome.code, name: namedHome.name, lat: namedHome.lat, lon: namedHome.lon, mode: view.data && homeTheWayItCame(shape, view.data.stops.length) ? (view.data.stops[0]?.arriveMode ?? "flight") : "flight" }
        : null),
    [ticketHome, namedHome, shape, view.data],
  );
  return (
    <section className="ticket" aria-label="Current route">
      {view.data?.stops.length ? (
        <NightMap stops={mapStops(view.data.stops)} home={home} className="h-60 rounded-t-[13px] sm:h-72" label={`Map of ${route.name}`} insetBottom={28}>
          <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 bg-gradient-to-t from-black/70 to-transparent px-4 pb-3 pt-8">
            <span className="whitespace-nowrap text-xs text-amber-soft/80">
              {routeCaption(shape, route)}
            </span>
            <NightMapKey modes={view.data.stops.slice(1).map((s) => s.legs.at(-1)?.mode ?? s.arriveMode)} />
          </div>
        </NightMap>
      ) : view.isPending ? (
        <div className="h-60 animate-pulse rounded-t-[13px] bg-board sm:h-72" />
      ) : null}
      <div className="flex flex-wrap items-start justify-between gap-3 p-4 sm:p-5">
        <div className="min-w-0">
          <div className="text-xs text-ink-faint">{tour ? "Current route" : TRIP_SHAPE_LABEL[shape].title}</div>
          <h2 className="title mt-1 text-xl font-semibold">
            <Link href={href} className="hover:underline">
              {route.name}
            </Link>
          </h2>
          <p className="mt-1 text-sm text-ink-soft">{route.cities.join(" → ") || "No stops yet"}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <ButtonLink href={href} variant="primary">
            {tour ? "Open route" : "Open the plan"}
          </ButtonLink>
          {tour ? canEdit ? <NewRouteButton tripId={trip.trip.id} /> : null : <ButtonLink href={`/trips/${trip.trip.id}/itinerary`}>Day by day</ButtonLink>}
        </div>
      </div>
      <div className="border-t-2 border-dashed border-line px-4 py-4 sm:px-5">
        {view.data ? <Timeline view={view.data} variant="inline" /> : <div className="h-9 animate-pulse rounded-md bg-paper-2" />}
        <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            ["Nights", String(route.totalNights)],
            tour ? ["Stops", String(route.stopCount)] : ["Days", String(route.totalNights + 1)],
            ["Home", shortDate(route.returnDate)],
            ["Per person, about", roughCad(route.estimatePerPersonCad ?? route.perPersonCad)],
          ].map(([label, value]) => (
            <div key={label} className="rounded-lg bg-paper px-3 py-2">
              <dt className="text-xs text-ink-faint">{label}</dt>
              <dd className="font-mono text-lg font-semibold">{value}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-3">
          <ChecksBadge level={route.checksLevel} />
        </div>
      </div>
    </section>
  );
}

/** Owner sets how many people are travelling; it drives every group budget. */
function GroupSize({ tripId, travellers }: { tripId: string; travellers: number }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [value, setValue] = useState(String(travellers));
  const save = useMutation({
    mutationFn: (n: number) => api(`/trips/${tripId}`, { method: "PATCH", body: { travellers: n } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.trip(tripId) });
      void qc.invalidateQueries({ queryKey: ["route"] });
      void qc.invalidateQueries({ queryKey: ["compare"] });
      toast("Group size saved", "ok");
    },
    onError: (e) => toast(e instanceof Error ? e.message : "That didn't save", "error"),
  });
  const n = Number(value);
  const valid = Number.isInteger(n) && n >= 1 && n <= 20;
  return (
    <div>
      <h3 className="text-xs font-semibold text-ink">Group size</h3>
      <form
        className="mt-1.5 flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && n !== travellers) save.mutate(n);
        }}
      >
        <Input
          type="number"
          min={1}
          max={20}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-label="Number of travellers"
          className="h-9 w-20"
        />
        <span className="text-sm text-ink-soft">travellers</span>
        <Button type="submit" size="sm" disabled={!valid || n === travellers || save.isPending} className="ml-auto">
          Save
        </Button>
      </form>
      <p className="mt-1.5 text-xs text-ink-faint">I multiply the per-person estimate by this for group budgets.</p>
    </div>
  );
}

function InviteFriends({ tripId }: { tripId: string }) {
  const [role, setRole] = useState<"editor" | "viewer">("editor");
  const [invite, setInvite] = useState<Invite | null>(null);
  const create = useMutation({
    mutationFn: () => api<Invite>(`/trips/${tripId}/invites`, { method: "POST", body: { role } }),
    onSuccess: setInvite,
  });
  return (
    <div id="invite" className="scroll-mt-20">
      <h3 className="text-xs font-semibold text-ink">Invite friends</h3>
      <div className="mt-1.5 flex gap-2">
        <Select aria-label="Role for the invite" value={role} onChange={(e) => setRole(e.target.value as "editor" | "viewer")} className="h-9 min-w-0 flex-1">
          <option value="editor">Editor: can edit</option>
          <option value="viewer">Viewer: votes only</option>
        </Select>
        <Button size="sm" variant="primary" className="h-9" onClick={() => create.mutate()} disabled={create.isPending}>
          Create link
        </Button>
      </div>
      {invite ? (
        <div className="mt-2 space-y-1.5">
          <Input readOnly value={invite.url} onFocus={(e) => e.currentTarget.select()} aria-label="Invite link" className="h-9" />
          <div className="flex items-center justify-between text-xs text-ink-soft">
            <span>
              {invite.role} link, expires {shortDate(invite.expiresAt.slice(0, 10))}
            </span>
            <CopyButton text={invite.url} />
          </div>
        </div>
      ) : null}
      {create.error ? <ErrorNote error={create.error} /> : null}
    </div>
  );
}

/** Copies the link; its icon turns into a tick for a moment (crossfading with a blur) and the button gives a beat. */
function CopyButton({ text }: { text: string }) {
  const toast = useToast();
  const [done, setDone] = useState(false);
  const confirm = usePulse();
  useEffect(() => {
    if (!done) return;
    const t = window.setTimeout(() => setDone(false), 1600);
    return () => window.clearTimeout(t);
  }, [done]);
  return (
    <Button
      size="sm"
      className={confirm.className}
      aria-label={done ? "Link copied" : "Copy the link"}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(
          () => {
            setDone(true);
            confirm.pulse();
          },
          () => toast("I couldn't copy that. Select the link and copy it by hand.", "error"),
        );
      }}
    >
      <SwapIcon on={done} onIcon={<CheckIcon className="h-3.5 w-3.5 text-ok" />} offIcon={<CopyIcon className="h-3.5 w-3.5" />} />
      {done ? "Copied" : "Copy"}
    </Button>
  );
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");

/** Who is on the trip; owners also invite people and set the group size here. */
function TravellersPanel({ trip }: { trip: TripDetail }) {
  const qc = useQueryClient();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const { me } = useAuth();
  const tripId = trip.trip.id;
  const isOwner = trip.role === "owner";
  const owners = trip.members.filter((m) => m.role === "owner").length;
  const onError = (e: unknown) => toast(e instanceof Error ? e.message : "That didn't save", "error");

  const setRole = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: Role }) =>
      api<Member[]>(`/trips/${tripId}/members/${userId}`, { method: "PUT", body: { role } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: keys.trip(tripId) }),
    onError,
  });
  const remove = useMutation({
    mutationFn: (userId: string) => api<Member[]>(`/trips/${tripId}/members/${userId}`, { method: "DELETE" }),
    onSuccess: (_data, userId) => {
      if (userId === me?.id) {
        void qc.invalidateQueries({ queryKey: keys.trips });
        router.push("/");
        return;
      }
      void qc.invalidateQueries({ queryKey: keys.trip(tripId) });
    },
    onError,
  });

  return (
    <Panel title={`Members · ${trip.members.length}`}>
      <ul className="space-y-2" data-testid="members">
        {trip.members.map((m) => {
          const self = m.id === me?.id;
          const lastOwner = m.role === "owner" && owners === 1;
          return (
            <li key={m.id} className="flex items-center gap-2.5 text-sm">
              <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-paper-2 font-mono text-[10px] font-semibold text-ink-soft">
                {initials(m.name)}
              </span>
              <span className="min-w-0 flex-1 truncate">
                {m.name}
                {self ? <span className="text-ink-faint"> (you)</span> : null}
              </span>
              {isOwner && !self ? (
                <Select
                  aria-label={`Role for ${m.name}`}
                  value={m.role}
                  disabled={setRole.isPending}
                  onChange={(e) => setRole.mutate({ userId: m.id, role: e.target.value as Role })}
                  className="h-8 text-xs"
                >
                  <option value="viewer">viewer</option>
                  <option value="editor">editor</option>
                  <option value="owner">owner</option>
                </Select>
              ) : (
                <Tag tone={m.role === "owner" ? "dark" : "plain"}>{m.role}</Tag>
              )}
              {(isOwner && !self) || (self && !lastOwner && !me?.isDemo) ? (
                <button
                  className="text-xs text-err hover:underline disabled:opacity-50"
                  disabled={remove.isPending}
                  aria-label={self ? "Leave this trip" : `Remove ${m.name}`}
                  onClick={async () => {
                    const yes = await confirm(
                      self
                        ? { title: `Leave ${trip.trip.name}?`, body: "You'll need a new invite to come back.", confirmLabel: "Leave the trip", danger: true }
                        : {
                            title: `Remove ${m.name} from ${trip.trip.name}?`,
                            body: "They lose access straight away. Their votes and what they added stay.",
                            confirmLabel: "Remove",
                            danger: true,
                          },
                    );
                    if (yes) remove.mutate(m.id);
                  }}
                >
                  {self ? "Leave" : "Remove"}
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {isOwner && owners === 1 ? <p className="mt-3 text-xs text-ink-faint">To leave, first make someone else an owner.</p> : null}
      {isOwner ? (
        <div className="mt-4 space-y-4 border-t border-line pt-4">
          <InviteFriends tripId={tripId} />
          <TripShapePicker trip={trip} />
          <GroupSize key={trip.trip.travellers ?? 1} tripId={tripId} travellers={trip.trip.travellers ?? 1} />
          <HomeCity trip={trip} />
        </div>
      ) : null}
    </Panel>
  );
}

/** What kind of trip this is: a tour, a stay in one place or a day trip. It decides what the trip's pages put first. */
function TripShapePicker({ trip }: { trip: TripDetail }) {
  const qc = useQueryClient();
  const toast = useToast();
  const tripId = trip.trip.id;
  const shape = tripShape(trip.trip);
  const save = useMutation({
    mutationFn: (next: TripShape) => api(`/trips/${tripId}`, { method: "PATCH", body: { shape: next } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.trip(tripId) });
      void qc.invalidateQueries({ queryKey: ["route"] });
    },
    onError: (e) => toast(e instanceof Error ? e.message : "That didn't save", "error"),
  });
  return (
    <fieldset data-testid="trip-shape">
      <legend className="text-xs font-semibold text-ink-soft">Kind of trip</legend>
      <div className="mt-1.5 grid grid-cols-3 gap-1" role="group">
        {TRIP_SHAPES.map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={shape === s}
            disabled={save.isPending}
            title={TRIP_SHAPE_LABEL[s].detail}
            onClick={() => (s === shape ? undefined : save.mutate(s))}
            className={`rounded-md border px-2 py-1.5 text-xs font-medium ${shape === s ? "border-board bg-board text-amber" : "border-line bg-card hover:border-ink-faint"}`}
          >
            {TRIP_SHAPE_LABEL[s].title}
          </button>
        ))}
      </div>
      <p className="mt-1.5 text-xs text-ink-faint">{TRIP_SHAPE_LABEL[shape].detail}.</p>
    </fieldset>
  );
}

/** Pages that aren't in the menu: what to do before going, and the trip day by day. */
function MorePages({ tripId }: { tripId: string }) {
  const links: [string, string, string][] = [
    ["todos", "To-dos", "Passports, passes and who still has to do what"],
    ["itinerary", "Itinerary", "Day by day, with a calendar feed and a printable copy"],
    ["today", "Today", "Tonight's hotel, today's tickets and plans"],
    ["guides", "Guides", "What people wrote about the cities on the route"],
  ];
  return (
    <Panel title="More for this trip">
      <ul className="space-y-1" data-testid="more-pages">
        {links.map(([seg, label, detail]) => (
          <li key={seg}>
            <Link href={`/trips/${tripId}/${seg}`} className="block rounded-lg px-2 py-1.5 hover:bg-paper">
              <span className="block text-sm font-medium">{label}</span>
              <span className="block text-xs text-ink-soft">{detail}</span>
            </Link>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/** Where the group flies from: with a city picked, flights there and home are part of the estimate. */
function HomeCity({ trip }: { trip: TripDetail }) {
  const qc = useQueryClient();
  const toast = useToast();
  const tripId = trip.trip.id;
  const save = useMutation({
    mutationFn: (code: string | null) => api(`/trips/${tripId}`, { method: "PATCH", body: { homeCityCode: code } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.trip(tripId) });
      void qc.invalidateQueries({ queryKey: ["route"] });
      toast("Home city saved", "ok");
    },
    onError: (e) => toast(e instanceof Error ? e.message : "That didn't save", "error"),
  });
  const known = trip.trip.homeCityCode;
  return (
    <div data-testid="home-city">
      <CityField
        id="trip-home-city"
        label="Home city"
        value={null}
        clearOnPick
        onChange={(c) => (c ? save.mutate(c.code) : undefined)}
        placeholder={trip.trip.homeCity ? `${trip.trip.homeCity}${known ? ` (${known})` : ""}` : "Toronto"}
      />
      <p className="mt-1.5 text-xs text-ink-faint">
        {known ? "I've added getting there and back to the cost estimate." : "Pick your city from the list and I'll add getting there and back to the cost estimate."}
      </p>
    </div>
  );
}

/** What trip setup did, or is doing, with a link to the full plan. */
function SetupCard({ tripId, isOwner }: { tripId: string; isOwner: boolean }) {
  const setup = useTripSetup(tripId);
  const s = setup.data;
  if (!s || s.state === "none" || (s.state === "ready" && !isOwner)) return null;
  const href = `/trips/${tripId}/setup`;
  const text =
    s.state === "done" && s.result
      ? s.result.summary
      : s.state === "running"
        ? "I'm setting this trip up: choosing cities, stays and ideas."
        : s.state === "ready"
          ? "Your setup answers are saved. I can draft a first plan from them."
          : "I couldn't finish setting up this trip. Your answers are saved, so you can try again.";
  return (
    <section className="rounded-2xl border border-line bg-card p-4" data-testid="setup-card">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xs font-semibold text-ink-soft">
          {s.state === "done" && s.result ? `Set up by ${PLANNER_NAME[s.result.planner]}` : "Trip setup"}
        </h2>
        <Link href={href} className="text-sm font-medium text-accent-text hover:underline">
          {s.state === "done" ? "See the plan" : s.state === "running" ? "Watch" : isOwner ? "Set it up" : "Open"}
        </Link>
      </div>
      <p className="mt-1.5 line-clamp-3 text-sm text-ink-soft">{text}</p>
    </section>
  );
}

/**
 * Putting a trip away, and bringing it back. Archiving takes it off everyone's list of trips (and stops its
 * reminders) with nothing lost; deleting it for good is on My trips, behind a question.
 */
function useArchive(trip: TripDetail) {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (archived: boolean) => api(`/trips/${trip.trip.id}`, { method: "PATCH", body: { archived } }),
    onSuccess: (_data, archived) => {
      void qc.invalidateQueries({ queryKey: keys.trip(trip.trip.id) });
      void qc.invalidateQueries({ queryKey: keys.trips });
      toast(archived ? `${trip.trip.name} is archived. It's under Archived on My trips.` : `${trip.trip.name} is back on My trips.`, "ok");
    },
    onError: (e: unknown) => toast(e instanceof Error ? e.message : "That didn't save", "error"),
  });
}

function ArchivedBanner({ trip }: { trip: TripDetail }) {
  const archive = useArchive(trip);
  if (!trip.trip.archivedAt) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-mark/60 bg-mark/10 px-4 py-3 text-sm" data-testid="archived-banner" role="status">
      <p className="min-w-0 flex-1">
        <span className="font-semibold">This trip is archived.</span>{" "}
        <span className="text-ink-soft">It's off everyone's list of trips and sends no reminders. Nothing was deleted.</span>
      </p>
      {trip.role === "owner" ? (
        <Button size="sm" onClick={() => archive.mutate(false)} disabled={archive.isPending} data-testid="restore-trip">
          Bring it back
        </Button>
      ) : null}
    </div>
  );
}

function ArchiveTrip({ trip }: { trip: TripDetail }) {
  const archive = useArchive(trip);
  const confirm = useConfirm();
  if (trip.role !== "owner" || trip.trip.archivedAt) return null;
  return (
    // A once-a-trip action: one quiet line at the foot of the column, not a card asking to be read on every visit.
    // The question it opens says what archiving does.
    <section className="px-1 text-sm" aria-label="Archive">
      <Button
        size="sm"
        variant="ghost"
        className="-ml-2.5 text-ink-faint"
        disabled={archive.isPending}
        data-testid="archive-trip"
        onClick={async () => {
          const yes = await confirm({
            title: `Archive ${trip.trip.name}?`,
            body: "It leaves everyone's list of trips and stops sending reminders. Nothing is deleted: it stays under Archived on My trips, and an owner can bring it back.",
            confirmLabel: "Archive trip",
          });
          if (yes) archive.mutate(true);
        }}
      >
        Archive this trip
      </Button>
    </section>
  );
}

/**
 * Shown once to someone who has just joined from an invite link. They used to land on the trip's home page with no
 * word about what they could now do or where to start; voting on the ideas is the first useful thing a friend does.
 */
function Welcome({ trip }: { trip: TripDetail }) {
  const router = useRouter();
  const params = useSearchParams();
  if (params.get("welcome") !== "1") return null;
  const base = `/trips/${trip.trip.id}`;
  const current = trip.routes.find((r) => r.isCurrent) ?? trip.routes[0];
  const can =
    trip.role === "viewer"
      ? "You can look around, vote on ideas and comment."
      : "You can vote on ideas, comment, and change the plan: stops, nights, tickets and hotels.";
  return (
    <>
      <section className="rounded-2xl border border-ok/40 bg-ok/10 p-4" aria-labelledby="welcome-heading" data-testid="welcome-card">
        <h2 id="welcome-heading" className="font-semibold">
          You&apos;re in. Welcome to {trip.trip.name}
        </h2>
        <p className="mt-1 text-sm text-ink-soft">{can} A good place to start is the ideas: vote them up or down to say what you&apos;d like to do.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <ButtonLink href={`${base}/swipe`} variant="primary" size="sm">
            Vote on the ideas
          </ButtonLink>
          {current ? (
            <ButtonLink href={routeHref(trip.trip.id, current.id)} size="sm">
              See the route
            </ButtonLink>
          ) : null}
          <ButtonLink href="/guide" size="sm" variant="ghost">
            How Gadaboo works
          </ButtonLink>
          <Button size="sm" variant="ghost" className="ml-auto" onClick={() => router.replace(base)}>
            Got it
          </Button>
        </div>
      </section>
      {/* Just joined: the taste quiz, so the group's ideas and the agent fit them from the start. */}
      <TasteNudge intro={`Your answers help ${trip.trip.name} fit you too.`} />
    </>
  );
}

/** The current route's cities, one photo after another, behind the trip's name. Credits are on the stop cards. */
function CoverStrip({ covers }: { covers: ReturnType<typeof routeCityCovers> }) {
  const shown = covers.slice(0, 6);
  return (
    <div className="flex h-full" data-testid="cover-strip">
      {shown.map((c, i) => (
        <div key={c.code} className="h-full min-w-0 flex-1">
          <Photo cover={c.cover} aspect="fill" alt="" credit={false} eager={i < 3} sizes={`${Math.ceil(100 / shown.length)}vw`} />
        </div>
      ))}
    </div>
  );
}

function TripHome({ tripId }: { tripId: string }) {
  const trip = useTrip(tripId);
  const router = useRouter();
  const [selected, setSelected] = useState<string[]>([]);
  // The current route is on this page anyway (same request as the card below): its ticket out says when the trip really leaves.
  const currentView = useRoute((trip.data?.routes.find((r) => r.isCurrent) ?? trip.data?.routes[0])?.id ?? "");

  if (trip.isPending) return <div className="mx-auto max-w-6xl px-4 py-8"><Spinner /></div>;
  if (trip.error) return <ScreenError error={trip.error} what="trip" tripId={tripId} onRetry={() => void trip.refetch()} />;
  const t = trip.data;
  // As everywhere: the route marked current, else the first.
  const current = t.routes.find((r) => r.isCurrent) ?? t.routes[0];
  const canEdit = hasRole(t.role, "editor");
  const compareReady = selected.length === 2;
  const covers = routeCityCovers(currentView.data);
  // A stay or a day trip has one plan; the list of routes only shows once someone made a second one.
  const showRoutes = movesBetweenPlaces(tripShape(t.trip)) || t.routes.length > 1;

  return (
    <>
      <BoardHeader
        title={t.trip.name}
        backdrop={covers.length ? <CoverStrip covers={covers} /> : undefined}
        meta={
          <>
            <BoardStat label="Departs" value={shortDate(setOffDate(t.trip.startDate, currentView.data?.stops[0]?.legs))} />
            {t.trip.homeCity ? <BoardStat label="From" value={t.trip.homeCity} /> : null}
            {showRoutes ? <BoardStat label="Routes" value={t.routes.length} /> : null}
            <BoardStat label="Group size" value={t.trip.travellers ?? 1} />
          </>
        }
      />
      {/* Two columns when the page itself is wide enough (the menu takes 255px of a laptop screen). */}
      <div className="@container">
        <main className="mx-auto grid max-w-6xl grid-cols-1 gap-5 px-4 py-5 sm:px-6 @[60rem]:grid-cols-[minmax(0,1fr)_300px]">
          <div className="min-w-0 space-y-5">
            <Suspense fallback={null}>
              <Welcome trip={t} />
            </Suspense>
            <ArchivedBanner trip={t} />
            <SetupCard tripId={tripId} isOwner={t.role === "owner"} />
            <WriteItUp tripId={tripId} />
            {current ? <CurrentRoute trip={t} route={current} /> : null}

            {/* The list is its own container: its rows turn into a table when the list is wide enough, wherever it sits. */}
            {showRoutes ? (
            <section aria-labelledby="routes-heading" className="@container overflow-visible rounded-2xl border border-line bg-card">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
                <div>
                  <h2 id="routes-heading" className="text-sm font-semibold">
                    All routes
                  </h2>
                  <p className="text-xs text-ink-soft">Tick two to compare them side by side.</p>
                </div>
                <Button
                  size="sm"
                  variant={compareReady ? "primary" : "secondary"}
                  disabled={!compareReady}
                  onClick={() => router.push(`/trips/${tripId}/compare?a=${selected[0]}&b=${selected[1]}`)}
                >
                  {compareReady ? "Compare selected" : `Compare (pick ${2 - selected.length} more)`}
                </Button>
              </div>
              <div
                className="hidden grid-cols-[auto_minmax(0,1fr)_3.5rem_4.25rem_5rem_7.25rem_2rem] gap-x-3 border-b border-line px-4 py-2 text-xs text-ink-faint @[36rem]:grid"
                aria-hidden
              >
                <span className="w-4" />
                <span>Route</span>
                <span>Nights</span>
                <span>Home</span>
                <span>Per person</span>
                <span>Checks</span>
                <span />
              </div>
              <ul className="divide-y divide-line">
                {t.routes.map((r) => (
                  <RouteRow
                    key={`${r.id}-${r.version}`}
                    route={r}
                    trip={t}
                    selected={selected.includes(r.id)}
                    onSelect={(checked) =>
                      setSelected((s) => (checked ? [...s.filter((x) => x !== r.id), r.id].slice(-2) : s.filter((x) => x !== r.id)))
                    }
                  />
                ))}
              </ul>
              {t.routes.length === 0 ? (
                <div className="flex flex-col items-center gap-3 px-4 py-6 text-center text-sm text-ink-soft">
                  <p>No routes yet.</p>
                  {canEdit ? <NewRouteButton tripId={tripId} /> : null}
                </div>
              ) : null}
            </section>
            ) : null}
          </div>
          <aside className="space-y-4">
            <TravellersPanel trip={t} />
            <MorePages tripId={tripId} />
            <SaveOffline tripId={tripId} currentRouteId={current?.id ?? null} />
            <ArchiveTrip trip={t} />
          </aside>
        </main>
      </div>
    </>
  );
}

export default function TripPage() {
  const { tripId } = useParams<{ tripId: string }>();
  return (
    <RequireAuth>
      <TripHome tripId={tripId} />
    </RequireAuth>
  );
}
