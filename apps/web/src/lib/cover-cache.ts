/**
 * "Save for offline" keeps the 640 px covers of the route's stops and planned places in their own cache. The service
 * worker (public/sw.js) answers photo requests to Wikimedia from it when the network can't, falling back to the
 * 640 px copy when the page asks for another width. Keep the name in step with COVERS in sw.js.
 */
export const COVERS_CACHE = "trippr-covers-v1";

/** Puts each photo in the cache unless it is there already. Returns how many are kept. Never throws. */
export async function cacheCovers(urls: string[], onProgress?: (done: number) => void): Promise<number> {
  if (typeof caches === "undefined" || !urls.length) return 0;
  let kept = 0;
  try {
    const cache = await caches.open(COVERS_CACHE);
    for (let i = 0; i < urls.length; i++) {
      const url = urls[i]!;
      try {
        if (!(await cache.match(url))) {
          // Wikimedia doesn't send CORS headers for photos: an opaque copy is still fine for an <img>.
          const res = await fetch(url, { mode: "no-cors", referrerPolicy: "no-referrer", credentials: "omit" });
          if (res.ok || res.type === "opaque") await cache.put(url, res);
          else continue;
        }
        kept++;
      } catch {
        // One photo that can't be fetched doesn't stop the rest.
      }
      onProgress?.(i + 1);
    }
  } catch {
    // No cache storage here (private mode in some browsers).
  }
  return kept;
}
