import type { Cover } from "@gadaboo/contracts";
import { commonsThumbUrl } from "@gadaboo/rules";
import { ImageResponse } from "next/og";
import { fetchShare } from "@/lib/share-server";
import { previewMap } from "@/lib/share-map";
import { tripLength } from "@/lib/share-format";

export const alt = "A trip shared on Gadaboo";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const NAVY = "#1f2b4d";
const ORANGE = "#f7941d";
const SOFT = "#b4bdd4";
const MAP_W = 560;
const MAP_H = 630;

/** The first stop's cover as a data URL, so the picture never waits on (or breaks with) a slow photo host. */
async function coverData(cover: Cover | null | undefined): Promise<string | null> {
  const url = cover?.file ? commonsThumbUrl(cover.file, 640) : (cover?.url ?? null);
  if (!url) return null;
  try {
    const res = await fetch(url, { headers: { "user-agent": "Gadaboo link preview (https://gadaboo.ca)" }, signal: AbortSignal.timeout(2500) });
    const type = res.headers.get("content-type") ?? "";
    if (!res.ok || !/^image\/(jpeg|png|webp)/.test(type)) return null;
    const bytes = Buffer.from(await res.arrayBuffer());
    return bytes.length > 2_000_000 ? null : `data:${type.split(";")[0]};base64,${bytes.toString("base64")}`;
  } catch {
    return null;
  }
}

/**
 * The picture a chat app shows for a shared trip (feature 13): the route on a map outline, the first stop's photo,
 * the title and "12 days · 5 cities". A trip that isn't shared any more gets a plain card that says so.
 */
export default async function SharedTripImage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const found = await fetchShare(slug, false);
  const share = found.kind === "ok" ? found.share : null;
  const map = share ? previewMap(share.stops.map((s) => ({ name: s.city.name, lat: s.city.lat, lon: s.city.lon, arriveMode: s.arriveMode })), MAP_W, MAP_H) : null;
  const photo = share ? await coverData(share.stops[0]?.city.cover) : null;
  const cities = share?.stops.map((s) => s.city.name) ?? [];
  // Plain separators: the image font may have no arrow.
  const route = cities.length > 5 ? `${cities.slice(0, 4).join(" · ")} and ${cities.length - 4} more` : cities.join(" · ");

  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", background: NAVY, color: "#ffffff" }}>
        <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", width: 640, padding: "48px 52px", position: "relative" }}>
          {photo ? (
            <img src={photo} alt="" width={640} height={630} style={{ position: "absolute", left: 0, top: 0, width: 640, height: 630, objectFit: "cover", opacity: 0.35 }} />
          ) : null}
          <div style={{ display: "flex", alignItems: "center", fontSize: 30, fontWeight: 700 }}>
            <div style={{ display: "flex", width: 36, height: 36, borderRadius: 10, background: ORANGE, marginRight: 14 }} />
            Gadaboo
          </div>
          <div style={{ display: "flex", flexDirection: "column" }}>
            <div style={{ display: "flex", fontSize: 22, letterSpacing: 5, color: SOFT, textTransform: "uppercase" }}>{share ? "Shared trip" : "Gadaboo"}</div>
            <div style={{ display: "flex", fontSize: share && share.title.length > 22 ? 56 : 72, fontWeight: 700, lineHeight: 1.05, marginTop: 10 }}>
              {share ? share.title : "This trip isn't shared any more"}
            </div>
            {share ? <div style={{ display: "flex", fontSize: 36, color: ORANGE, marginTop: 18, fontWeight: 700 }}>{tripLength(share)}</div> : null}
            {share ? <div style={{ display: "flex", fontSize: 24, color: SOFT, marginTop: 14 }}>{route}</div> : null}
          </div>
          <div style={{ display: "flex", fontSize: 22, color: SOFT }}>Open it, then copy it into your own trip</div>
        </div>
        <div style={{ display: "flex", width: MAP_W, height: MAP_H, background: "#16203a" }}>
          {map ? (
            <svg width={MAP_W} height={MAP_H} viewBox={`0 0 ${MAP_W} ${MAP_H}`}>
              {map.dots.map((d, i) => (
                <circle key={`d${i}`} cx={d.x} cy={d.y} r={1.8} fill="#3a4a73" />
              ))}
              {map.paths.map((p, i) => (
                <path key={`p${i}`} d={p} fill="none" stroke={ORANGE} strokeWidth={4} strokeLinecap="round" />
              ))}
              {map.points.map((p, i) => (
                <circle key={`s${i}`} cx={p.x} cy={p.y} r={i === 0 ? 10 : 7} fill={i === 0 ? ORANGE : "#ffffff"} stroke={NAVY} strokeWidth={3} />
              ))}
            </svg>
          ) : null}
        </div>
      </div>
    ),
    size,
  );
}
