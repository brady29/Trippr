import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { GuideText } from "@/components/guide-text";
import { CopyToTrips } from "@/components/copy-to-trips";
import { BoardHeader } from "@/components/shell";
import { SharedFacts, SharedMap, SharedStops, SharedStrip } from "@/components/shared-trip";
import { fetchShare } from "@/lib/share-server";
import { copiedTimes, tripLength } from "@/lib/share-format";

/**
 * A shared trip's whole page (docs/mindtrip-features-spec.md, feature 13), drawn on the server from the API's public
 * share view: /t/<slug>, and /sample, the demo's own share for someone looking around from the welcome page.
 */

const HIDDEN = { index: false, follow: false } as const;

export async function sharedTripMetadata(slug: string): Promise<Metadata> {
  const found = await fetchShare(slug);
  if (found.kind !== "ok") return { robots: HIDDEN, openGraph: { title: "A trip on Gadaboo" } };
  const s = found.share;
  const cities = s.stops.map((x) => x.city.name);
  const description = `${tripLength(s)}: ${cities.slice(0, 6).join(", ")}${cities.length > 6 ? " and more" : ""}. Open it and copy it into your own trip on Gadaboo.`;
  return {
    description,
    // Only trips their owner listed in the gallery are for search engines.
    robots: s.listed ? { index: true, follow: true } : HIDDEN,
    alternates: { canonical: `/t/${slug}` },
    openGraph: { type: "website", siteName: "Gadaboo", title: s.title, description, url: `/t/${slug}` },
    twitter: { card: "summary_large_image", title: s.title, description },
  };
}

function Gone({ title, body }: { title: string; body: string }) {
  return (
    <>
      <BoardHeader title="Not shared" doc="Shared trip" width="max-w-xl" />
      <main className="mx-auto max-w-xl px-4 py-8 sm:px-6">
        <section className="rounded-2xl border border-line bg-card p-5" data-testid="share-gone">
          <h1 className="">{title}</h1>
          <p className="mt-1 text-sm text-ink-soft">{body}</p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Link href="/trips/popular" className="inline-flex h-10 items-center rounded-lg bg-accent px-4 text-sm font-medium text-on-accent hover:bg-accent-hover">
              See popular trips
            </Link>
            <Link href="/" className="inline-flex h-10 items-center rounded-lg border border-line px-4 text-sm font-medium hover:border-ink-faint">
              Plan your own
            </Link>
          </div>
        </section>
      </main>
    </>
  );
}

/** `sample`: opened from the welcome page's "Look around a sample trip", so it says so and offers the way back to start. */
export async function SharedTripPage({ slug, sample = false }: { slug: string; sample?: boolean }) {
  const found = await fetchShare(slug);
  if (found.kind === "missing") notFound();
  if (found.kind === "gone") return <Gone title="This trip isn't shared any more" body="Whoever shared it has turned the link off. Copies people already made are still theirs." />;
  if (found.kind === "error") return <Gone title="I can't load this trip right now" body="Try again in a minute." />;
  const share = found.share;
  const copied = copiedTimes(share.copies);

  return (
    <>
      <BoardHeader
        title={share.title}
        doc={[share.title, "Shared trip"]}
        width="max-w-4xl"
        meta={
          <>
            <span className="text-amber">{tripLength(share)}</span>
            <span className="text-amber-soft/80">{share.countries.map((c) => c.name).join(", ")}</span>
            {copied ? <span className="text-amber-soft/80" data-testid="share-copied">{copied}</span> : null}
            {share.people ? <span className="text-amber-soft/80">By {share.people.join(", ")}</span> : null}
          </>
        }
        actions={
          <>
            <a href="#copy" className="inline-flex h-8 items-center rounded-lg bg-accent px-3 text-xs font-semibold text-on-accent hover:bg-accent-hover">
              Copy to my trips
            </a>
            <Link href="/" className="inline-flex h-8 items-center rounded-lg border border-amber-soft/40 px-3 text-xs font-semibold text-amber hover:border-amber" data-testid="share-plan-own">
              Plan your own trip
            </Link>
          </>
        }
      />
      <main className="mx-auto max-w-4xl space-y-5 px-4 py-6 sm:px-6" data-testid="shared-trip">
        {sample ? (
          <p className="rounded-2xl border border-line bg-card px-4 py-3 text-sm text-ink-soft" data-testid="sample-note">
            A sample trip, planned on Gadaboo. Copy it to start from it, or{" "}
            <Link href="/" className="font-semibold text-accent-text underline-offset-2 hover:underline">
              plan your own from scratch
            </Link>
            .
          </p>
        ) : null}
        <SharedMap share={share} />
        <SharedStrip share={share} />
        <SharedFacts share={share} />
        <SharedStops share={share} />
        {share.guides?.length ? (
          <section className="space-y-4" aria-label="Guides" data-testid="shared-guides">
            <h2 className="title text-lg font-semibold">Guides from travellers</h2>
            {share.guides.map((g) => (
              <article key={g.id} className="rounded-2xl border border-line bg-card p-4">
                <h3 className="font-semibold">{g.title}</h3>
                <p className="text-xs text-ink-soft">
                  {g.cityName} · by {g.author.name}
                </p>
                <div className="mt-2">
                  <GuideText markdown={g.bodyMd} places={g.places} />
                </div>
              </article>
            ))}
          </section>
        ) : null}
        <CopyToTrips slug={share.slug} title={share.title} />
        <p className="text-center text-xs text-ink-faint">
          Shared from Gadaboo, where groups plan big trips together.{" "}
          <Link href="/" className="underline-offset-2 hover:underline">
            Plan your own
          </Link>{" "}
          ·{" "}
          <Link href="/trips/popular" className="underline-offset-2 hover:underline">
            More trips to copy
          </Link>
        </p>
      </main>
    </>
  );
}
