import type { MediaItem } from "@gadaboo/contracts";
import { mentionsPlace, socialVideo } from "@gadaboo/rules";

/**
 * Short videos of a place from YouTube's Data API (search.list, which needs
 * a key: YOUTUBE_API_KEY). Each search costs 100 of the 10,000 units a key
 * gets a day, so about 100 places a day; answers are cached with the rest of
 * a place's media, so a trip's cards cost a search each once a month.
 * Only embeddable, safe-search videos under four minutes whose title names
 * the place are kept; they play in YouTube's own player on the card.
 */

export interface YouTubeDeps {
  fetchImpl: typeof fetch;
  apiKey: string;
  timeoutMs?: number;
}

type SearchItem = { id?: { videoId?: string }; snippet?: { title?: string; channelTitle?: string; thumbnails?: Record<string, { url?: string }> } };

const unescape = (s: string) =>
  s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

/** Search results as card clips: only those whose title is about the place, at most `max`. */
export function parseYouTube(body: unknown, keywords: string[], max = 2): MediaItem[] {
  const items = ((body as { items?: SearchItem[] })?.items ?? []) as SearchItem[];
  const out: MediaItem[] = [];
  for (const it of items) {
    const id = it.id?.videoId;
    const title = unescape(it.snippet?.title ?? "");
    if (!id || !/^[\w-]{11}$/.test(id) || !mentionsPlace(title, keywords)) continue;
    const clip = socialVideo(`https://www.youtube.com/shorts/${id}`);
    if (!clip) continue;
    const thumbs = it.snippet?.thumbnails ?? {};
    out.push({
      kind: "embed",
      provider: "youtube",
      embedUrl: clip.embedUrl,
      poster: thumbs.high?.url ?? thumbs.medium?.url ?? clip.thumbUrl,
      watchUrl: clip.watchUrl,
      credit: { author: unescape(it.snippet?.channelTitle ?? "") || null, licence: null, licenceUrl: null, sourceUrl: clip.watchUrl, source: "YouTube" },
    });
    if (out.length >= max) break;
  }
  return out;
}

export async function youtubeShorts(deps: YouTubeDeps, query: string, keywords: string[], max = 2): Promise<MediaItem[]> {
  if (!keywords.length) return [];
  const params = new URLSearchParams({
    part: "snippet",
    type: "video",
    videoDuration: "short",
    videoEmbeddable: "true",
    safeSearch: "strict",
    maxResults: "8",
    q: `${query} #shorts`,
    key: deps.apiKey,
  });
  const res = await deps.fetchImpl(`https://www.googleapis.com/youtube/v3/search?${params}`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(deps.timeoutMs ?? 5000),
  });
  if (!res.ok) throw new Error(`YouTube search answered ${res.status}`);
  return parseYouTube(await res.json(), keywords, max);
}
