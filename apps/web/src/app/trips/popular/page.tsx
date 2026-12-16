import type { GalleryItem, GalleryLength } from "@gadaboo/contracts";
import type { Metadata } from "next";
import Link from "next/link";
import { Photo } from "@/components/photo";
import { BoardHeader } from "@/components/shell";
import { GALLERY_LENGTH_LABEL, copiedTimes, galleryFilter, galleryHref, tripLength } from "@/lib/share-format";
import { fetchGallery } from "@/lib/share-server";

/**
 * Popular trips (feature 13): routes their owners shared and listed, the most copied in the last 90 days first.
 * Open to everyone, signed in or not. Filters are plain links, so the page works without JavaScript.
 */

export const metadata: Metadata = {
  title: "Popular trips",
  description: "Trips people planned on Gadaboo and shared. Open one and copy it into your own trip.",
};

type Props = { searchParams: Promise<{ country?: string | string[]; length?: string | string[] }> };

const CHIP = "inline-flex h-8 items-center rounded-full border px-3 text-xs font-medium transition-colors";
const chip = (on: boolean) => `${CHIP} ${on ? "border-accent bg-accent text-on-accent" : "border-line bg-card text-ink-soft hover:border-ink-faint hover:text-ink"}`;

function Card({ item }: { item: GalleryItem }) {
  const copied = copiedTimes(item.copies);
  return (
    <li>
      <Link href={`/t/${item.slug}`} className="ticket block overflow-hidden transition-transform hover:-translate-y-0.5" data-testid="gallery-card">
        <Photo cover={item.cover} aspect="16/9" alt="" credit={false} sizes="(min-width: 1024px) 360px, (min-width: 640px) 50vw, 100vw" />
        <div className="space-y-1 px-4 py-3">
          <h2 className="truncate font-semibold">{item.title}</h2>
          <p className="font-mono text-[11px] text-ink-soft">{tripLength({ days: item.days, cityCount: item.cities.length })}</p>
          <p className="truncate text-xs text-ink-soft">{item.cities.join(" → ")}</p>
          {copied ? <p className="text-xs font-medium text-accent">{copied}</p> : null}
        </div>
      </Link>
    </li>
  );
}

export default async function PopularTripsPage({ searchParams }: Props) {
  const filter = galleryFilter(await searchParams);
  const page = await fetchGallery(filter);
  const lengths: (GalleryLength | null)[] = [null, "short", "medium", "long"];

  return (
    <>
      <BoardHeader eyebrow="Gallery" title="Popular trips" doc="Popular trips" width="max-w-5xl" meta={<span className="text-amber-soft/80">Shared by the people who planned them. Copy one and make it yours.</span>} />
      <main className="mx-auto max-w-5xl space-y-5 px-4 py-6 sm:px-6" data-testid="gallery">
        <nav className="space-y-2" aria-label="Filter trips">
          <div className="flex flex-wrap gap-1.5">
            {lengths.map((l) => (
              <Link key={l ?? "any"} href={galleryHref({ country: filter.country, length: l })} className={chip(filter.length === l)} aria-current={filter.length === l ? "true" : undefined}>
                {l ? GALLERY_LENGTH_LABEL[l] : "Any length"}
              </Link>
            ))}
          </div>
          {page && page.countries.length > 1 ? (
            <div className="flex flex-wrap gap-1.5">
              <Link href={galleryHref({ length: filter.length })} className={chip(filter.country === null)}>
                All countries
              </Link>
              {page.countries.map((c) => (
                <Link key={c.iso} href={galleryHref({ country: c.iso, length: filter.length })} className={chip(filter.country === c.iso)}>
                  {c.name}
                </Link>
              ))}
            </div>
          ) : null}
        </nav>

        {!page ? (
          <p className="rounded-2xl border border-line bg-card p-5 text-sm text-ink-soft">I can&apos;t load the gallery right now. Try again in a minute.</p>
        ) : page.items.length === 0 ? (
          <p className="rounded-2xl border border-line bg-card p-5 text-sm text-ink-soft" data-testid="gallery-empty">
            {filter.country || filter.length ? "No shared trips match that yet." : "No one has shared a trip here yet."}{" "}
            <Link href="/" className="font-medium text-accent underline-offset-2 hover:underline">
              Plan your own
            </Link>
          </p>
        ) : (
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {page.items.map((item) => (
              <Card key={item.slug} item={item} />
            ))}
          </ul>
        )}
      </main>
    </>
  );
}
