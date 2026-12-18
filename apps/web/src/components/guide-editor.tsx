"use client";

import type { ActivityPage, GuideStatus, GuideVisibility, LibraryActivity } from "@gadaboo/contracts";
import { GUIDE_MAX_CHARS, mentionMarkdown } from "@gadaboo/rules";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { mentionQuery, wrapSelection, prefixLines, type Edit } from "@/lib/guide-editing";
import { GuideText } from "./guide-text";
import { Button, Input, Label, Select } from "./ui";
import { keys } from "@/lib/query-keys";

export interface GuideDraft {
  title: string;
  cityCode: string;
  bodyMd: string;
  visibility: GuideVisibility;
  status: GuideStatus;
}

/** Said wherever a guide can be made public. */
export function PublishingNote() {
  return (
    <p className="text-xs text-ink-soft" data-testid="publishing-note">
      Publishing lets Gadaboo show your guide in the app and on shared trips. Use only your own words and photos.
    </p>
  );
}

function usePlaceSearch(tripId: string, cityCode: string, q: string | null) {
  const [debounced, setDebounced] = useState(q);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 200);
    return () => clearTimeout(t);
  }, [q]);
  return useQuery({
    queryKey: keys.guides.placeSearch(tripId, cityCode, debounced),
    queryFn: () =>
      api<ActivityPage>(`/trips/${tripId}/activities/page?limit=8&city=${encodeURIComponent(cityCode)}${debounced ? `&q=${encodeURIComponent(debounced)}` : ""}`),
    enabled: debounced !== null && Boolean(cityCode),
    staleTime: 60_000,
  });
}

/**
 * Writing a guide: Markdown with a small toolbar, and @ to link one of the trip's ideas (it shows as the idea's card
 * with its photo once saved). A preview shows it as readers will.
 */
export function GuideEditor({
  tripId,
  cities,
  initial,
  pending,
  onSave,
  onCancel,
}: {
  tripId: string;
  cities: { code: string; name: string }[];
  initial: GuideDraft;
  pending: boolean;
  onSave: (draft: GuideDraft) => void;
  onCancel?: () => void;
}) {
  const [title, setTitle] = useState(initial.title);
  const [cityCode, setCityCode] = useState(initial.cityCode || cities[0]?.code || "");
  const [body, setBody] = useState(initial.bodyMd);
  const [visibility, setVisibility] = useState<GuideVisibility>(initial.visibility);
  const [preview, setPreview] = useState(false);
  const [mention, setMention] = useState<{ start: number; end: number; q: string } | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const places = usePlaceSearch(tripId, cityCode, mention?.q ?? null);
  const cityChoices = cities.some((c) => c.code === cityCode) || !cityCode ? cities : [{ code: cityCode, name: cityCode }, ...cities];

  /** Apply an edit to the text and put the caret where it says. */
  const apply = (edit: Edit) => {
    setBody(edit.text);
    requestAnimationFrame(() => {
      const el = area.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(edit.selectionStart, edit.selectionEnd);
    });
  };
  const selection = () => ({ start: area.current?.selectionStart ?? body.length, end: area.current?.selectionEnd ?? body.length });
  const checkMention = (text: string, caret: number) => setMention(mentionQuery(text, caret));

  const pick = (a: LibraryActivity) => {
    if (!mention) return;
    const link = `${mentionMarkdown(a.id, a.title)} `;
    apply({ text: body.slice(0, mention.start) + link + body.slice(mention.end), selectionStart: mention.start + link.length, selectionEnd: mention.start + link.length });
    setMention(null);
  };

  const tools: [string, string, () => void][] = [
    ["B", "Bold", () => apply(wrapSelection(body, selection(), "**", "**", "bold words"))],
    ["I", "Italic", () => apply(wrapSelection(body, selection(), "_", "_", "words"))],
    ["H", "Heading", () => apply(prefixLines(body, selection(), "## "))],
    ["•", "List", () => apply(prefixLines(body, selection(), "- "))],
    ["Link", "Link", () => apply(wrapSelection(body, selection(), "[", "](https://)", "link text"))],
    [
      "@ Place",
      "Link a place",
      () => {
        const { start, end } = selection();
        const before = start > 0 && !/\s/.test(body[start - 1]!) ? " @" : "@";
        const text = body.slice(0, start) + before + body.slice(end);
        apply({ text, selectionStart: start + before.length, selectionEnd: start + before.length });
        setMention({ start: start + before.length - 1, end: start + before.length, q: "" });
      },
    ],
  ];

  const save = (status: GuideStatus) => onSave({ title: title.trim(), cityCode, bodyMd: body, visibility, status });
  const ready = Boolean(title.trim() && cityCode) && !pending;

  return (
    <form className="space-y-4" onSubmit={(e) => e.preventDefault()} data-testid="guide-editor">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_12rem]">
        <div>
          <Label htmlFor="guide-title">Title</Label>
          <Input id="guide-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder="Chengdu in three days" />
        </div>
        <div>
          <Label htmlFor="guide-city">City</Label>
          <Select id="guide-city" className="w-full" value={cityCode} onChange={(e) => setCityCode(e.target.value)}>
            {cityChoices.map((c) => (
              <option key={c.code} value={c.code}>
                {c.name}
              </option>
            ))}
          </Select>
        </div>
      </div>

      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1" role="toolbar" aria-label="Formatting">
            {tools.map(([label, name, run]) => (
              <Button key={name} type="button" size="sm" variant="ghost" onClick={run} aria-label={name} title={name} disabled={preview}>
                {label}
              </Button>
            ))}
          </div>
          <Button type="button" size="sm" variant="ghost" onClick={() => setPreview((p) => !p)} aria-pressed={preview}>
            {preview ? "Edit" : "Preview"}
          </Button>
        </div>
        {preview ? (
          <div className="mt-1 min-h-48 rounded-xl border border-line bg-card p-3">
            <GuideText markdown={body} />
          </div>
        ) : (
          <div className="relative mt-1">
            <textarea
              ref={area}
              aria-label="Guide text"
              className="min-h-64 w-full rounded-xl border border-line bg-card p-3 font-mono text-sm leading-relaxed focus:outline-none focus:ring-2 focus:ring-sky"
              value={body}
              maxLength={GUIDE_MAX_CHARS}
              placeholder={"What would you tell a friend going here?\n\nType @ to link a place from the trip."}
              onChange={(e) => {
                setBody(e.target.value);
                checkMention(e.target.value, e.target.selectionStart);
              }}
              onKeyUp={(e) => checkMention(e.currentTarget.value, e.currentTarget.selectionStart)}
              onClick={(e) => checkMention(e.currentTarget.value, e.currentTarget.selectionStart)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && mention) {
                  e.preventDefault();
                  setMention(null);
                }
              }}
            />
            {mention ? (
              <div className="absolute inset-x-2 bottom-2 z-10 rounded-xl border border-line bg-paper p-2 shadow-lg" role="listbox" aria-label="Places to link" data-testid="place-picker">
                <div className="px-1 pb-1 text-[11px] text-ink-soft">{mention.q ? `Places matching "${mention.q}"` : "Type a place name"}</div>
                {places.data?.items.length ? (
                  <ul className="max-h-48 overflow-y-auto">
                    {places.data.items.map((a) => (
                      <li key={a.id}>
                        <button
                          type="button"
                          role="option"
                          aria-selected={false}
                          className="w-full rounded-lg px-2 py-1.5 text-left text-sm hover:bg-paper-2"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => pick(a)}
                        >
                          {a.title}
                          {a.tags.length ? <span className="ml-2 text-xs text-ink-soft">{a.tags.slice(0, 2).join(", ")}</span> : null}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="px-1 text-xs text-ink-faint">{places.isFetching ? "Looking..." : "No places found in this city."}</p>
                )}
              </div>
            ) : null}
          </div>
        )}
        <p className="mt-1 text-[11px] text-ink-faint">**bold**, _italic_, ## heading, - list. HTML isn&apos;t shown.</p>
      </div>

      <fieldset className="space-y-1.5">
        <legend className="text-sm font-medium">Who can read it once published</legend>
        <label className="flex items-center gap-2 text-sm">
          <input type="radio" name="guide-visibility" checked={visibility === "trip"} onChange={() => setVisibility("trip")} />
          People on this trip
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="radio" name="guide-visibility" checked={visibility === "public"} onChange={() => setVisibility("public")} />
          Anyone, after Gadaboo reviews it
        </label>
        {visibility === "public" ? <PublishingNote /> : null}
      </fieldset>

      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="primary" disabled={!ready} onClick={() => save("published")}>
          Publish
        </Button>
        <Button type="button" disabled={!ready} onClick={() => save("draft")}>
          Save draft
        </Button>
        {onCancel ? (
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
      </div>
    </form>
  );
}
