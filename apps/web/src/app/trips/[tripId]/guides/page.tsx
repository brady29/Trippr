"use client";

import type { GuideSummary } from "@gadaboo/contracts";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { CityGuides, GuideCard, WriteItUp } from "@/components/guides";
import { BoardHeader, BoardStat, RequireAuth } from "@/components/shell";
import { ButtonLink, ErrorNote, Spinner } from "@/components/ui";
import { useRouteCities, useTripGuides } from "@/lib/guides";
import { useTrip } from "@/lib/queries";

/** The trip's guides by city, in the route's order; guides for cities no longer on the route come last. */
function byCity(guides: GuideSummary[], order: { code: string; name: string }[]): { code: string; name: string; guides: GuideSummary[] }[] {
  const groups = new Map<string, { code: string; name: string; guides: GuideSummary[] }>();
  for (const c of order) groups.set(c.code, { ...c, guides: [] });
  for (const g of guides) {
    if (!groups.has(g.cityCode)) groups.set(g.cityCode, { code: g.cityCode, name: g.cityName, guides: [] });
    groups.get(g.cityCode)!.guides.push(g);
  }
  return [...groups.values()].filter((x) => x.guides.length);
}

function Guides({ tripId }: { tripId: string }) {
  const params = useSearchParams();
  const city = params.get("city") ?? "";
  const trip = useTrip(tripId);
  const cities = useRouteCities(tripId);
  const q = useTripGuides(tripId);
  const guides = q.data?.guides ?? [];
  const cityName = cities.find((c) => c.code === city)?.name ?? guides.find((g) => g.cityCode === city)?.cityName ?? city;
  return (
    <>
      <BoardHeader
        eyebrow={`${trip.data?.trip.name ?? "Trip"} · guides`}
        title={city ? `Guides to ${cityName}` : "Guides"}
        doc={["Guides", trip.data?.trip.name]}
        width="max-w-3xl"
        meta={q.data ? <BoardStat label="Guides" value={guides.length} /> : null}
        actions={
          q.data?.canWrite ? (
            <ButtonLink href={`/trips/${tripId}/guides/new${city ? `?city=${encodeURIComponent(city)}` : ""}`} size="sm" variant="board">
              Write a guide
            </ButtonLink>
          ) : undefined
        }
      />
      <main className="mx-auto max-w-3xl space-y-5 px-4 py-5 sm:px-6">
        <WriteItUp tripId={tripId} />
        {q.isPending ? <Spinner /> : null}
        {q.error ? <ErrorNote error={q.error} /> : null}
        {city ? (
          <>
            <Link href={`/trips/${tripId}/guides`} className="text-sm text-sky hover:underline">
              All guides
            </Link>
            <CityGuides tripId={tripId} cityCode={city} cityName={cityName} />
          </>
        ) : q.data ? (
          <>
            {byCity(guides, cities).map((group) => (
              <section key={group.code} aria-label={`Guides to ${group.name}`} className="space-y-2">
                <h2 className="text-sm font-semibold">
                  <Link href={`/trips/${tripId}/guides?city=${encodeURIComponent(group.code)}`} className="hover:underline">
                    {group.name}
                  </Link>
                </h2>
                <ul className="space-y-2">
                  {group.guides.map((g) => (
                    <GuideCard key={g.id} guide={g} tripId={tripId} />
                  ))}
                </ul>
              </section>
            ))}
            {!guides.length ? (
              <p className="text-sm text-ink-soft">
                No guides yet. Write what you&apos;d tell a friend going to one of these cities, for the group or for anyone.
              </p>
            ) : null}
            {cities.length ? (
              <section aria-label="Cities on the route" className="text-sm">
                <h2 className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-soft">Cities on the route</h2>
                <div className="flex flex-wrap gap-1.5">
                  {cities.map((c) => (
                    <Link key={c.code} href={`/trips/${tripId}/guides?city=${encodeURIComponent(c.code)}`} className="rounded-full border border-line px-2.5 py-0.5 text-xs hover:bg-paper-2">
                      {c.name}
                    </Link>
                  ))}
                </div>
              </section>
            ) : null}
          </>
        ) : null}
      </main>
    </>
  );
}

export default function GuidesPage() {
  const { tripId } = useParams<{ tripId: string }>();
  return (
    <RequireAuth>
      <Suspense fallback={<Spinner />}>
        <Guides tripId={tripId} />
      </Suspense>
    </RequireAuth>
  );
}
