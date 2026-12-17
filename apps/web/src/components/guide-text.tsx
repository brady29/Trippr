"use client";

import type { GuidePlace, WikivoyageCity } from "@gadaboo/contracts";
import { parseGuide, type GuideInline } from "@gadaboo/rules";
import { Fragment, type ReactNode } from "react";
import { creditLine } from "@/lib/media";
import { useWikivoyage } from "@/lib/guides";

/**
 * A guide's text. It is parsed into blocks and drawn as React elements, so whatever anyone types (HTML included)
 * only ever shows as text: there is no innerHTML anywhere here. Links open in a new tab without a referrer.
 */
function Inline({ pieces, places }: { pieces: GuideInline[]; places: Map<string, GuidePlace> }): ReactNode {
  return pieces.map((p, i) => {
    switch (p.kind) {
      case "text":
        return <Fragment key={i}>{p.text}</Fragment>;
      case "strong":
        return (
          <strong key={i} className="font-semibold">
            <Inline pieces={p.children} places={places} />
          </strong>
        );
      case "em":
        return (
          <em key={i}>
            <Inline pieces={p.children} places={places} />
          </em>
        );
      case "link":
        return (
          <a key={i} href={p.href} target="_blank" rel="noopener noreferrer nofollow ugc" className="text-sky underline-offset-2 hover:underline">
            {p.text}
          </a>
        );
      case "mention": {
        const known = places.get(p.id);
        return (
          <span key={i} className="rounded bg-mark/25 px-1 font-medium" title={known ? `${known.title}, an idea in this trip` : undefined} data-testid="guide-mention">
            {known?.title ?? p.label}
          </span>
        );
      }
    }
  });
}

export function GuideText({ markdown, places = [] }: { markdown: string; places?: GuidePlace[] }) {
  const byId = new Map(places.map((p) => [p.id, p]));
  const blocks = parseGuide(markdown);
  if (!blocks.length) return <p className="text-sm text-ink-soft">Nothing written yet.</p>;
  return (
    <div className="space-y-3 text-sm leading-relaxed" data-testid="guide-text">
      {blocks.map((b, i) =>
        b.kind === "heading" ? (
          b.level === 2 ? (
            <h2 key={i} className="pt-1 text-base font-semibold">
              <Inline pieces={b.inline} places={byId} />
            </h2>
          ) : (
            <h3 key={i} className="pt-1 text-sm font-semibold">
              <Inline pieces={b.inline} places={byId} />
            </h3>
          )
        ) : b.kind === "list" ? (
          <ul key={i} className="list-disc space-y-1 pl-5">
            {b.items.map((item, j) => (
              <li key={j}>
                <Inline pieces={item} places={byId} />
              </li>
            ))}
          </ul>
        ) : (
          <p key={i}>
            <Inline pieces={b.inline} places={byId} />
          </p>
        ),
      )}
    </div>
  );
}

/** The ideas a guide mentions, as cards with a photo where one is known. */
export function PlaceCards({ places }: { places: GuidePlace[] }) {
  if (!places.length) return null;
  return (
    <section aria-label="Places in this guide">
      <h2 className="mb-2 font-mono text-[11px] uppercase tracking-[0.2em] text-ink-faint">Places in this guide</h2>
      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-testid="guide-places">
        {places.map((p) => (
          <li key={p.id} className="flex gap-3 overflow-hidden rounded-xl border border-line bg-card">
            <div className="relative aspect-[4/3] w-28 shrink-0 bg-board/80">
              {p.photo ? (
                <img src={p.photo.url} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" className="h-full w-full object-cover" title={creditLine(p.photo)} />
              ) : null}
            </div>
            <div className="min-w-0 py-2 pr-2">
              <div className="truncate text-sm font-medium">{p.title}</div>
              {p.tags.length ? <div className="truncate text-xs text-ink-soft">{p.tags.join(", ")}</div> : null}
              {p.summary ? <p className="mt-0.5 line-clamp-2 text-xs text-ink-soft">{p.summary}</p> : null}
              {p.summaryLabel ? <p className="text-[10px] text-ink-faint">{p.summaryLabel}</p> : null}
              {p.photo ? <p className="truncate text-[10px] text-ink-faint">{creditLine(p.photo)}</p> : null}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Wikivoyage's own words for a city, unchanged, with its link and licence. Nothing shows when there are none. */
export function WikivoyageSections({ cityCode, compact = false }: { cityCode: string; compact?: boolean }) {
  const q = useWikivoyage(cityCode);
  if (!q.data) return null;
  return <WikivoyageText city={q.data} compact={compact} />;
}

export function WikivoyageText({ city, compact = false }: { city: WikivoyageCity; compact?: boolean }) {
  return (
    <section className="rounded-2xl border border-line bg-card p-4" aria-label="From Wikivoyage travellers" data-testid="wikivoyage">
      <h2 className="text-sm font-semibold">From Wikivoyage travellers</h2>
      <div className="mt-2 space-y-2">
        {city.sections.map((s) => (
          <details key={s.key} open={!compact && s.key === "see"} className="group">
            <summary className="cursor-pointer text-sm font-medium text-sky">{s.title}</summary>
            <div className="mt-1 space-y-1.5 text-sm leading-relaxed">
              {s.blocks.map((b, i) =>
                b.kind === "heading" ? (
                  <h3 key={i} className="pt-1 text-xs font-semibold uppercase tracking-wide text-ink-soft">
                    {b.text}
                  </h3>
                ) : b.kind === "item" ? (
                  <p key={i} className="pl-3">
                    {b.name ? <span className="font-medium">{b.name}</span> : null}
                    {b.name && b.text ? ". " : ""}
                    {b.text}
                  </p>
                ) : (
                  <p key={i}>{b.text}</p>
                ),
              )}
              {s.truncated ? (
                <p className="text-xs">
                  <a href={city.url} target="_blank" rel="noopener noreferrer" className="text-sky hover:underline">
                    Read the rest on Wikivoyage
                  </a>
                </p>
              ) : null}
            </div>
          </details>
        ))}
      </div>
      <p className="mt-3 text-[11px] text-ink-faint">
        From the{" "}
        <a href={city.url} target="_blank" rel="noopener noreferrer" className="underline">
          {city.article} article on Wikivoyage
        </a>
        , written by its travellers. Shown as written, under{" "}
        <a href={city.licenceUrl} target="_blank" rel="noopener noreferrer" className="underline">
          {city.licence}
        </a>
        .
      </p>
    </section>
  );
}
