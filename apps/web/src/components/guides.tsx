"use client";

import type { GuideSummary } from "@gadaboo/contracts";
import { shortDate } from "@gadaboo/rules";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { countByCity, guideHref, guideName, guidesLabel, mentionedInText, guidesMentioning, useGuideActions, useTripGuides } from "@/lib/guides";
import { WikivoyageSections } from "./guide-text";
import { Button, Tag } from "./ui";

/** "Draft", "Public", "Waiting for review" ... for a guide's card. */
export function guideStatusText(g: Pick<GuideSummary, "status" | "visibility" | "review">): string | null {
  if (g.status === "draft") return "Draft";
  if (g.visibility !== "public") return null;
  return g.review === "approved" ? "Public" : g.review === "rejected" ? "Not approved" : "Waiting for review";
}

export function GuideCard({ guide, tripId }: { guide: GuideSummary; tripId: string }) {
  const status = guideStatusText(guide);
  // Guides from other trips open by their own id; the page works for any trip the reader is on.
  return (
    <li>
      <Link href={guideHref(tripId, guide.id)} className="block rounded-xl border border-line bg-card px-3 py-2 hover:bg-paper" data-testid="guide-card">
        <div className="flex items-start justify-between gap-2">
          <span className="text-sm font-medium">{guide.title}</span>
          {status ? <Tag tone={guide.status === "draft" ? "plain" : "amber"}>{status}</Tag> : null}
        </div>
        <div className="text-xs text-ink-soft">
          {guide.author.me ? "You" : guide.author.name}
          {guide.tripDates ? ` · ${shortDate(guide.tripDates.start)} to ${shortDate(guide.tripDates.end)}` : ""}
          {guide.tripId !== tripId ? " · another trip" : ""}
        </div>
        {guide.excerpt ? <p className="mt-1 line-clamp-2 text-xs text-ink-soft">{guide.excerpt}</p> : null}
      </Link>
    </li>
  );
}

/**
 * A city's guides: the group's own, public ones from other trips, a way to write one, and Wikivoyage's own words.
 * Shown on the library when one city is picked and in a stop's activities drawer.
 */
export function CityGuides({ tripId, cityCode, cityName, compact = false }: { tripId: string; cityCode: string; cityName: string; compact?: boolean }) {
  const q = useTripGuides(tripId, cityCode);
  const guides = q.data?.guides ?? [];
  return (
    <div className="space-y-3" data-testid="city-guides">
      <section aria-label={`Guides to ${cityName}`} className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Guides to {cityName}</h2>
          {q.data?.canWrite ? (
            <Link href={`/trips/${tripId}/guides/new?city=${encodeURIComponent(cityCode)}`} className="text-xs font-medium text-sky hover:underline">
              Write a guide
            </Link>
          ) : null}
        </div>
        {guides.length ? (
          <ul className="space-y-2">
            {guides.map((g) => (
              <GuideCard key={g.id} guide={g} tripId={tripId} />
            ))}
          </ul>
        ) : q.data ? (
          <p className="text-xs text-ink-soft">No guides to {cityName} yet.</p>
        ) : null}
      </section>
      <WikivoyageSections cityCode={cityCode} compact={compact} />
    </div>
  );
}

/** The "2 guides" chip on a stop card. */
export function GuidesChip({ tripId, cityCode, cityName }: { tripId: string; cityCode: string; cityName: string }) {
  const q = useTripGuides(tripId);
  const n = q.data ? (countByCity(q.data.guides.filter((g) => g.status === "published")).get(cityCode) ?? 0) : 0;
  if (!n) return null;
  return (
    <Link
      href={`/trips/${tripId}/guides?city=${encodeURIComponent(cityCode)}`}
      className="tap inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium text-sky hover:bg-sky/10"
      aria-label={`${guidesLabel(n)} to ${cityName}`}
      data-testid="stop-guides"
    >
      {guidesLabel(n)}
    </Link>
  );
}

/** "Mentioned in Sam's Chengdu guide" on a map pin's card. */
export function MentionedIn({ tripId, activityId }: { tripId: string; activityId: string }) {
  const q = useTripGuides(tripId);
  const guides = q.data?.guides ?? [];
  const text = mentionedInText(guides, activityId);
  const first = guidesMentioning(guides, activityId)[0];
  if (!text || !first) return null;
  return (
    <p className="mt-2 text-sm" data-testid="mentioned-in">
      <Link href={guideHref(tripId, first.id)} className="text-sky hover:underline" title={guideName(first)}>
        {text}
      </Link>
    </p>
  );
}

/** "Write it up" on the trip home, once the trip's last day has passed. */
export function WriteItUp({ tripId }: { tripId: string }) {
  const q = useTripGuides(tripId);
  const { writeUp } = useGuideActions();
  const router = useRouter();
  if (!q.data?.writeUp.available) return null;
  return (
    <section className="rounded-2xl border border-line bg-card p-4" aria-labelledby="write-it-up" data-testid="write-it-up">
      <h2 id="write-it-up" className="text-sm font-semibold">
        How was it?
      </h2>
      <p className="mt-1 text-sm text-ink-soft">
        I&apos;ll draft a guide for each city from what you planned, liked and commented on, in your own words. You edit it and choose who sees it.
      </p>
      <Button
        className="mt-3"
        variant="primary"
        size="sm"
        disabled={writeUp.isPending}
        onClick={() =>
          writeUp.mutate(tripId, {
            onSuccess: (res) => router.push(res.guides.length === 1 ? guideHref(tripId, res.guides[0]!.id) : `/trips/${tripId}/guides`),
          })
        }
      >
        {writeUp.isPending ? "Writing..." : "Write it up"}
      </Button>
    </section>
  );
}
