import type { Candidate } from "@google/genai";
import { safeWebUrl } from "@gadaboo/rules";
import type { Place, Source } from "../model";

/** Hosts whose search-result links are Google's redirects rather than the page itself. */
const REDIRECT_HOSTS = new Set(["vertexaisearch.cloud.google.com"]);

/** A web result's site, from its domain (or a title that is just a domain, as Vertex AI often gives). */
const siteOf = (web: { domain?: string; title?: string }) => {
  const domain = web.domain ?? (web.title && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(web.title) ? web.title : null);
  return domain ? safeWebUrl(`https://${domain}/`) : null;
};

/**
 * What a response's grounding showed the model: search results (with their site's home page, since Vertex AI gives
 * a redirect for many of them), pages URL context read successfully, and Google Maps places. Only public https
 * links are kept. `searched` says whether Google Search ran.
 */
export function groundingOf(candidate: Candidate | undefined): { sources: Source[]; places: Place[]; searched: boolean } {
  const meta = candidate?.groundingMetadata;
  const chunks = meta?.groundingChunks ?? [];
  const cited = new Map<number, string>();
  for (const support of meta?.groundingSupports ?? []) {
    for (const i of support.groundingChunkIndices ?? []) if (!cited.has(i) && support.segment?.text) cited.set(i, support.segment.text);
  }
  const sources: Source[] = [];
  const places: Place[] = [];
  chunks.forEach((chunk, i) => {
    if (chunk.web) {
      const uri = safeWebUrl(chunk.web.uri);
      const site = siteOf(chunk.web);
      const url = uri ?? site;
      if (url) {
        const direct = !uri || !REDIRECT_HOSTS.has(new URL(uri).hostname);
        sources.push({ kind: "web", url, direct, title: chunk.web.title ?? chunk.web.domain ?? null, site, citedText: cited.get(i) ?? null });
      }
    }
    if (chunk.maps) {
      const uri = safeWebUrl(chunk.maps.uri);
      if (uri) {
        sources.push({ kind: "maps", url: uri, direct: true, title: chunk.maps.title ?? null, site: null, citedText: cited.get(i) ?? null });
        if (chunk.maps.title) places.push({ title: chunk.maps.title, url: uri, placeId: chunk.maps.placeId ?? null });
      }
    }
  });
  for (const page of candidate?.urlContextMetadata?.urlMetadata ?? []) {
    const ok = !page.urlRetrievalStatus || page.urlRetrievalStatus === "URL_RETRIEVAL_STATUS_SUCCESS";
    const url = ok ? safeWebUrl(page.retrievedUrl) : null;
    if (url) sources.push({ kind: "page", url, direct: true, title: null, site: null, citedText: null });
  }
  return { sources, places, searched: Boolean(meta?.webSearchQueries?.length || chunks.some((c) => c.web)) };
}
