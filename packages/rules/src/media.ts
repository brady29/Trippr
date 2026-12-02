/**
 * Photos and short videos for a place, as the swipe cards show them. Two
 * kinds of source, both free to show with credit or through the platform's
 * own player:
 *
 *  - the clip the group shared (TikTok, YouTube Shorts, Instagram Reels),
 *    played through the platform's embed;
 *  - Wikimedia Commons: the place's own Wikidata photo and video, then
 *    freely licensed photos taken near its pin.
 */

export type SocialProvider = "youtube" | "tiktok" | "instagram";

export interface SocialVideo {
  provider: SocialProvider;
  id: string;
  /** The platform's player, muted and looping where it allows. */
  embedUrl: string;
  /** A still to show before it plays; null when the platform gives none without a call (TikTok, Instagram). */
  thumbUrl: string | null;
  /** Where "Open on …" goes. */
  watchUrl: string;
}

const parse = (raw: string) => {
  try {
    return new URL(raw.trim());
  } catch {
    return null;
  }
};

/** The short video behind a shared link, if it is one. */
export function socialVideo(raw: string | null | undefined): SocialVideo | null {
  if (!raw) return null;
  const u = parse(raw);
  if (!u || (u.protocol !== "https:" && u.protocol !== "http:")) return null;
  const host = u.hostname.toLowerCase().replace(/^(www|m)\./, "");

  let yt: string | null = null;
  if (host === "youtu.be") yt = u.pathname.slice(1).split("/")[0] ?? null;
  else if (host === "youtube.com" || host === "music.youtube.com") {
    yt = u.searchParams.get("v") ?? /^\/(?:shorts|embed|live)\/([^/?#]+)/.exec(u.pathname)?.[1] ?? null;
  }
  if (yt && /^[A-Za-z0-9_-]{11}$/.test(yt)) {
    return {
      provider: "youtube",
      id: yt,
      embedUrl: `https://www.youtube-nocookie.com/embed/${yt}?autoplay=1&mute=1&loop=1&playlist=${yt}&playsinline=1&controls=0&modestbranding=1&rel=0&enablejsapi=1`,
      thumbUrl: `https://i.ytimg.com/vi/${yt}/hqdefault.jpg`,
      watchUrl: `https://www.youtube.com/watch?v=${yt}`,
    };
  }

  if (host === "tiktok.com") {
    const id = /\/video\/(\d{8,25})/.exec(u.pathname)?.[1];
    if (id) {
      return {
        provider: "tiktok",
        id,
        embedUrl: `https://www.tiktok.com/player/v1/${id}?autoplay=1&muted=1&loop=1&controls=0&progress_bar=0&music_info=0&description=0&rel=0`,
        thumbUrl: null,
        watchUrl: u.toString(),
      };
    }
  }

  if (host === "instagram.com") {
    const m = /^\/(reels?|p|tv)\/([A-Za-z0-9_-]{5,40})/.exec(u.pathname);
    if (m) {
      const kind = m[1] === "reels" ? "reel" : m[1]!;
      return { provider: "instagram", id: m[2]!, embedUrl: `https://www.instagram.com/${kind}/${m[2]}/embed`, thumbUrl: null, watchUrl: `https://www.instagram.com/${kind}/${m[2]}/` };
    }
  }
  return null;
}

export interface CommonsFile {
  /** "File:Senso-ji at night.jpg" */
  title: string;
  mime: string;
  width: number;
  height: number;
  /** Metres from the place's pin, when found by distance. */
  distanceM?: number | null;
}

const NOT_A_PHOTO = /\b(map|plan|diagram|logo|flag|coat of arms|emblem|seal|icon|sign(?:board|age)?|signs|chart|route|location|locator|svg|scan|ticket|stamp|menu|floor|timetable|panorama of the map)\b/i;
const IMAGE_MIME = /^image\/(jpeg|png|webp)$/;
const VIDEO_MIME = /^video\/(webm|ogg|mp4)$/;

const words = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !["the", "and", "file", "jpg", "jpeg", "png", "webp", "img", "dsc"].includes(w));

/** Words that name a kind of place rather than this one: "museum" alone says nothing about which museum. */
const GENERIC = new Set([
  "museum", "museo", "musee", "temple", "shrine", "park", "garden", "gardens", "market", "street", "restaurant", "cafe",
  "bar", "night", "old", "new", "national", "city", "tower", "square", "station", "centre", "center", "house", "hall",
  "food", "local", "best", "famous", "tour", "visit", "trip", "travel", "with", "from",
]);

/**
 * The words that pick this place out from others: its name's words, without the city's (every video of
 * "Chongqing hot pot" mentions Chongqing, so do videos of everything else there) and without generic ones.
 */
export function placeKeywords(title: string, cityName?: string | null): string[] {
  const city = new Set(words(cityName ?? ""));
  return [...new Set(words(title).filter((w) => !city.has(w) && !GENERIC.has(w)))];
}

/** Whether a caption or file name is about the place: it names its key words (two of them when it has two or more). */
export function mentionsPlace(text: string, keywords: string[]): boolean {
  if (!keywords.length) return false;
  const have = new Set(words(text));
  const hits = keywords.filter((k) => have.has(k)).length;
  return hits >= Math.min(2, keywords.length);
}

/** What to search photo and video sites for: the name, with the city when the name doesn't already say it. */
export function mediaSearchText(title: string, cityName?: string | null): string {
  const t = title.trim();
  if (!cityName || words(t).some((w) => words(cityName).includes(w))) return t;
  return `${t} ${cityName}`;
}

/** Whether a Commons file looks like a photo or clip of a place (not a map, a logo or a tiny thumbnail). */
export function usableCommonsFile(f: CommonsFile): "image" | "video" | null {
  if (NOT_A_PHOTO.test(f.title.replace(/[_-]/g, " "))) return null;
  if (IMAGE_MIME.test(f.mime) && f.width >= 640 && f.height >= 400 && f.width / f.height < 3) return "image";
  if (VIDEO_MIME.test(f.mime)) return "video";
  return null;
}

/**
 * The best files found near a place: usable ones only, those whose name
 * shares words with the place's name first, then the closest; at most `max`.
 */
export function rankNearbyFiles<T extends CommonsFile>(files: readonly T[], placeName: string, max = 4): T[] {
  const name = new Set(words(placeName));
  const scored = files
    .filter((f) => usableCommonsFile(f))
    .map((f) => {
      const overlap = words(f.title).filter((w) => name.has(w)).length;
      return { f, score: overlap * 1000 - (f.distanceM ?? 500) };
    })
    .sort((a, b) => b.score - a.score);
  const seen = new Set<string>();
  const out: T[] = [];
  for (const { f } of scored) {
    // Burst shots ("IMG 1234", "IMG 1235") are near-duplicates: keep one per base name.
    const base = f.title.replace(/[\d_\s()-]+(?=\.[a-z]+$)/i, "");
    if (seen.has(base)) continue;
    seen.add(base);
    out.push(f);
    if (out.length >= max) break;
  }
  return out;
}

/** Commons' "Artist" is HTML (often a link); the credit line wants plain words. */
export function plainCredit(html: string | null | undefined, max = 80): string | null {
  if (!html) return null;
  const text = html
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
