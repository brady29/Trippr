"use client";

import type { Activity, CreateActivityBody } from "@gadaboo/contracts";
import { isFixedDate, whenLabel, type When } from "@gadaboo/rules";
import { useState, type ReactNode } from "react";
import {
  useAddComment,
  useComments,
  useCreateActivity,
  useDeleteActivity,
  useUpdateActivity,
  useVote,
} from "@/lib/queries";
import { useConfirm } from "./confirm";
import { EnrichmentBlock, GenericNameSubtitle } from "./enrichment";
import { ChatIcon, StarIcon, ThumbDownIcon, ThumbUpIcon } from "./icons";
import { PlaceEditor } from "./place-editor";
import { PlaceLinks } from "./place-links";
import { SwapIcon, usePulse } from "./motion";
import { ActionMenu, Button, ErrorNote, Input, Label, Select, Spinner, Tag } from "./ui";

function Comments({ activityId, canComment }: { activityId: string; canComment: boolean }) {
  const comments = useComments(activityId, true);
  const add = useAddComment(activityId);
  const [text, setText] = useState("");
  return (
    <div className="mt-2 space-y-2 rounded-lg bg-paper p-2.5">
      {comments.isPending ? <Spinner label="Loading comments" /> : null}
      {comments.data?.length === 0 ? <p className="text-xs text-ink-faint">No comments yet.</p> : null}
      <ul className="space-y-1.5">
        {comments.data?.map((c) => {
          const pending = c.id.startsWith("pending-");
          return (
            <li key={c.id} className={`text-sm transition-opacity ${pending ? "pending-soft" : ""}`} aria-busy={pending || undefined}>
              <span className="font-medium">{c.author.name}</span> <span className="text-ink-soft">{c.text}</span>
            </li>
          );
        })}
      </ul>
      {canComment ? (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!text.trim()) return;
            // The comment is in the list already (see useAddComment); the box is free for the next one straight away.
            add.mutate(text.trim());
            setText("");
          }}
        >
          <Input
            value={text}
            maxLength={280}
            onChange={(e) => setText(e.target.value)}
            placeholder="Short comment"
            aria-label="Add a comment"
            className="h-10"
          />
          <Button size="sm" type="submit" disabled={!text.trim()} className="h-10 px-3.5">
            Post
          </Button>
        </form>
      ) : null}
    </div>
  );
}

/** One activity with votes, comments and an optional control (the planned toggle). */
export function ActivityItem({
  activity,
  canVote,
  leading,
  footer,
  canEdit = false,
}: {
  activity: Activity;
  canVote: boolean;
  leading?: ReactNode;
  footer?: ReactNode;
  /** Editors can change or delete the activity everywhere it appears. */
  canEdit?: boolean;
}) {
  const vote = useVote();
  const remove = useDeleteActivity();
  const confirm = useConfirm();
  const [showComments, setShowComments] = useState(false);
  const [commentsMounted, setCommentsMounted] = useState(false);
  const upPulse = usePulse();
  const downPulse = usePulse();
  const [editing, setEditing] = useState(false);
  const [placing, setPlacing] = useState(false);
  const status = activity.placeStatus ?? "unplaced";
  const cast = (value: -1 | 1) => vote.mutate({ activityId: activity.id, value: activity.myVote === value ? 0 : value });
  if (editing) {
    return (
      <li data-testid="activity-item">
        <ActivityForm
          mode="edit"
          initial={activity}
          tripId=""
          cityCode={activity.cityCode}
          cityName={activity.cityName}
          onDone={() => setEditing(false)}
        />
      </li>
    );
  }
  return (
    <li className="rounded-xl border border-line bg-card p-3" data-testid="activity-item">
      <div className="flex items-start gap-3">
        {leading}
        <div className="min-w-0 flex-1">
          <div className="font-medium leading-snug">
            {activity.url ? (
              <a href={activity.url} target="_blank" rel="noreferrer" className="hover:underline">
                {activity.title}
              </a>
            ) : (
              activity.title
            )}
          </div>
          <GenericNameSubtitle activity={activity} />
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-ink-soft">
            {isFixedDate(activity.when) ? (
              <span className="inline-flex items-center gap-1 font-medium text-stamp">
                <StarIcon className="h-3 w-3" />
                {whenLabel(activity.when)}
              </span>
            ) : null}
            {activity.costCad != null ? <span>${activity.costCad} CAD</span> : null}
            {activity.tags.map((t) => (
              <Tag key={t}>{t}</Tag>
            ))}
            {canEdit && (status === "check" || status === "not_found") ? (
              <button onClick={() => setPlacing(true)} className="font-medium text-stamp hover:underline">
                {status === "check" ? "Check the pin" : "Not found on the map"}
              </button>
            ) : null}
          </div>
          <EnrichmentBlock activity={activity} />
          <PlaceLinks activity={activity} className="mt-1.5 text-xs" />
          {footer}
        </div>
        {/* Each vote is a full 36px square (it was the 16px icon), lit and filled when it's yours. */}
        <div className="-mr-1 -mt-1 flex shrink-0 flex-col items-center">
          <button
            aria-label={`Vote up ${activity.title}`}
            aria-pressed={activity.myVote === 1}
            disabled={!canVote}
            onClick={() => {
              cast(1);
              if (activity.myVote !== 1) upPulse.pulse();
            }}
            className={`grid h-9 w-9 place-items-center rounded-lg transition-colors ${activity.myVote === 1 ? "bg-ok/15 text-ok" : "text-ink-faint hover:bg-paper-2 hover:text-ink"} disabled:opacity-40 ${upPulse.className}`}
          >
            <SwapIcon on={activity.myVote === 1} onIcon={<ThumbUpIcon fill="currentColor" fillOpacity={0.25} />} offIcon={<ThumbUpIcon />} />
          </button>
          <span className="font-mono text-xs font-semibold tabular-nums" data-testid="votes">
            {activity.votes}
          </span>
          <button
            aria-label={`Vote down ${activity.title}`}
            aria-pressed={activity.myVote === -1}
            disabled={!canVote}
            onClick={() => {
              cast(-1);
              if (activity.myVote !== -1) downPulse.pulse();
            }}
            className={`grid h-9 w-9 place-items-center rounded-lg transition-colors ${activity.myVote === -1 ? "bg-err/15 text-err" : "text-ink-faint hover:bg-paper-2 hover:text-ink"} disabled:opacity-40 ${downPulse.className}`}
          >
            <SwapIcon on={activity.myVote === -1} onIcon={<ThumbDownIcon fill="currentColor" fillOpacity={0.25} />} offIcon={<ThumbDownIcon />} />
          </button>
        </div>
      </div>
      {/* Comments are the one thing everyone does here, so they stay in view; pinning, editing and deleting are rarer
          and an editor's alone, so they sit together under one "More" button instead of three links in a row. */}
      <div className="mt-1 flex items-center gap-3 text-xs">
        <button
          onClick={() => {
            setShowComments((s) => !s);
            setCommentsMounted(true);
          }}
          className="-ml-1.5 inline-flex h-8 items-center gap-1.5 rounded-lg px-1.5 text-ink-soft hover:bg-paper-2 hover:text-ink"
          aria-expanded={showComments}
        >
          <ChatIcon className="h-3.5 w-3.5" />
          {activity.commentCount} comment{activity.commentCount === 1 ? "" : "s"}
        </button>
        {canEdit ? (
          <div className="ml-auto">
            <ActionMenu
              label={`More for ${activity.title}`}
              actions={[
                { label: activity.lat != null ? "Move the pin on the map" : "Find it on the map", onSelect: () => setPlacing((p) => !p) },
                { label: "Edit", onSelect: () => setEditing(true) },
                {
                  label: "Delete",
                  danger: true,
                  disabled: remove.isPending,
                  onSelect: async () => {
                    const yes = await confirm({
                      title: `Delete "${activity.title}"?`,
                      body: "It leaves the library and every route that planned it, with its votes and comments. This can't be undone.",
                      confirmLabel: "Delete",
                      danger: true,
                    });
                    if (yes) remove.mutate(activity.id);
                  },
                },
              ]}
            />
          </div>
        ) : null}
      </div>
      {placing && canEdit ? <PlaceEditor activity={activity} onClose={() => setPlacing(false)} /> : null}
      {/* The comments open out of this card (and fold back into it) rather than appearing under it. Loaded on the
          first open, then kept, so closing can animate too. */}
      {commentsMounted ? (
        <div className="expand" data-open={showComments || undefined} inert={!showComments}>
          <div>
            <Comments activityId={activity.id} canComment={canVote} />
          </div>
        </div>
      ) : null}
    </li>
  );
}

type WhenKind = "none" | "on" | "range" | "weekdays";
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const whenKind = (when: When | null | undefined): WhenKind =>
  !when ? "none" : "on" in when ? "on" : "from" in when ? "range" : "weekdays";

/** Create an activity in a city; it then appears in every route that stops there. */
export function NewActivityForm({ tripId, cityCode, cityName, onCreated }: { tripId: string; cityCode: string; cityName: string; onCreated?: () => void }) {
  return <ActivityForm mode="create" tripId={tripId} cityCode={cityCode} cityName={cityName} onDone={onCreated} />;
}

/** Add an activity to a city's library, or edit one everywhere it appears. */
export function ActivityForm({
  mode,
  initial,
  tripId,
  cityCode,
  cityName,
  onDone,
}: {
  mode: "create" | "edit";
  initial?: Activity;
  tripId: string;
  cityCode: string;
  cityName: string;
  onDone?: () => void;
}) {
  const create = useCreateActivity();
  const update = useUpdateActivity();
  const pending = create.isPending || update.isPending;
  const error = create.error ?? update.error;
  const w = initial?.when ?? null;
  const [title, setTitle] = useState(initial?.title ?? "");
  const [tags, setTags] = useState(initial?.tags.join(", ") ?? "");
  const [url, setUrl] = useState(initial?.url ?? "");
  const [website, setWebsite] = useState(initial?.website ?? "");
  const [ticketUrl, setTicketUrl] = useState(initial?.ticketUrl ?? "");
  const [reserveUrl, setReserveUrl] = useState(initial?.reserveUrl ?? "");
  const [moreLinks, setMoreLinks] = useState(Boolean(initial?.website || initial?.ticketUrl || initial?.reserveUrl));
  const [cost, setCost] = useState(initial?.costCad != null ? String(initial.costCad) : "");
  const [kind, setKind] = useState<WhenKind>(whenKind(w));
  const [on, setOn] = useState(w && "on" in w ? w.on : "");
  const [from, setFrom] = useState(w && "from" in w ? w.from : "");
  const [to, setTo] = useState(w && "to" in w ? w.to : "");
  const [days, setDays] = useState<number[]>(w && "weekdays" in w ? w.weekdays : []);

  const when = (): When | null => {
    if (kind === "on" && on) return { on };
    if (kind === "range" && from && to) return { from, to };
    if (kind === "weekdays" && days.length) return { weekdays: days };
    return null;
  };

  const fields = () => ({
    title: title.trim(),
    tags: tags
      .split(",")
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean),
    when: when(),
    url: url.trim() || null,
    costCad: cost ? Number(cost) : null,
    website: website.trim() || null,
    ticketUrl: ticketUrl.trim() || null,
    reserveUrl: reserveUrl.trim() || null,
  });

  return (
    <form
      className={`space-y-2.5 rounded-xl border p-3 ${mode === "edit" ? "border-ink-faint bg-card" : "border-dashed border-ink-faint/60"}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (mode === "edit" && initial) {
          update.mutate({ id: initial.id, body: fields() }, { onSuccess: () => onDone?.() });
          return;
        }
        const body: CreateActivityBody = { tripId, cityCode, ...fields() };
        create.mutate(body, {
          onSuccess: () => {
            setTitle("");
            setTags("");
            setUrl("");
            setWebsite("");
            setTicketUrl("");
            setReserveUrl("");
            setCost("");
            setKind("none");
            onDone?.();
          },
        });
      }}
    >
      <div className="text-xs font-semibold uppercase tracking-[0.14em] text-ink-soft">
        {mode === "edit" ? `Edit activity in ${cityName}` : `Add an activity in ${cityName}`}
      </div>
      <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What is it?" aria-label="Activity title" required />
      <div className="grid grid-cols-2 gap-2">
        <Input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="Tags: food, tech" aria-label="Tags" />
        <Input type="number" min={0} step="1" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="Cost (CAD)" aria-label="Cost in CAD" />
      </div>
      <Input type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Where you saw it: a video or article (optional)" aria-label="Link" />
      {moreLinks ? (
        <div className="space-y-2">
          <Input type="url" value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="Official website" aria-label="Website" />
          <Input type="url" value={ticketUrl} onChange={(e) => setTicketUrl(e.target.value)} placeholder="Ticket page" aria-label="Ticket page" />
          <Input type="url" value={reserveUrl} onChange={(e) => setReserveUrl(e.target.value)} placeholder="Reservation page" aria-label="Reservation page" />
        </div>
      ) : (
        <button type="button" onClick={() => setMoreLinks(true)} className="text-xs text-sky hover:underline">
          Add website, tickets or reservations
        </button>
      )}
      <div>
        <Label htmlFor={`when-${cityCode}`}>Fixed date</Label>
        <Select id={`when-${cityCode}`} value={kind} onChange={(e) => setKind(e.target.value as WhenKind)} className="w-full">
          <option value="none">Any day</option>
          <option value="on">On one date</option>
          <option value="range">Between two dates</option>
          <option value="weekdays">On certain weekdays</option>
        </Select>
      </div>
      {kind === "on" ? <Input type="date" value={on} onChange={(e) => setOn(e.target.value)} aria-label="Date" required /> : null}
      {kind === "range" ? (
        <div className="grid grid-cols-2 gap-2">
          <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" required />
          <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" required />
        </div>
      ) : null}
      {kind === "weekdays" ? (
        <div className="flex flex-wrap gap-1">
          {WEEKDAYS.map((d, i) => (
            <button
              type="button"
              key={d}
              aria-pressed={days.includes(i)}
              onClick={() => setDays((s) => (s.includes(i) ? s.filter((x) => x !== i) : [...s, i].sort()))}
              className={`rounded-md border px-2 py-1 text-xs ${days.includes(i) ? "border-board bg-board text-amber" : "border-line"}`}
            >
              {d}
            </button>
          ))}
        </div>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" size="sm" disabled={pending || !title.trim()}>
          {mode === "edit" ? "Save changes" : `Add to ${cityName}`}
        </Button>
        {mode === "edit" ? (
          <Button size="sm" variant="ghost" onClick={() => onDone?.()}>
            Cancel
          </Button>
        ) : null}
      </div>
      {error ? <ErrorNote error={error} /> : null}
    </form>
  );
}
