/*
 * Gadaboo's service worker: keeps the app itself working without a connection.
 *
 *  - Built files (/_next/static, fonts, icons) never change once published:
 *    served from the cache first.
 *  - Pages: the network first (so a deploy shows up), the copy saved last time
 *    when the network fails or is too slow, and a small offline page when a page
 *    was never opened online.
 *  - Nothing else from other origins is touched: the API's answers are kept by the
 *    app itself (per account, in IndexedDB), and map tiles stay online-only.
 *  - Cover photos from Wikimedia that "Save for offline" kept (lib/cover-cache.ts):
 *    the network first, the saved copy when it fails. A page asking for another
 *    width of a saved photo gets the saved 640 px copy.
 */
// Each cache has its own version. Bump STATIC when an icon or the manifest changes (their URLs stay the same and are
// served from the cache first); bump PAGES only to drop every page people saved for offline.
const STATIC = "trippr-static-v3";
const PAGES = "trippr-pages-v1";
const COVERS = "trippr-covers-v1";
// What was shared to Gadaboo, waiting for the /share page.
const SHARED = "trippr-shared-v1";
const COVER_HOST = "upload.wikimedia.org";
const PAGE_TIMEOUT_MS = 4000;

const OFFLINE_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline · Gadaboo</title>
<style>body{font-family:system-ui,sans-serif;background:#f4f4f2;color:#1f2b4d;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px;text-align:center}h1{color:#1f2b4d}a{color:#1f5fbf}</style></head>
<body><main><h1>You're offline</h1><p>This page isn't saved on this device yet. Pages you've opened before, and trips you saved for offline, still work.</p><p><a href="/">Back to my trips</a></p></main></body></html>`;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(PAGES)
      .then((cache) => cache.add(new Request("/", { cache: "reload" })).catch(() => undefined))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("trippr-") && ![STATIC, PAGES, COVERS, SHARED].includes(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  // Signing out forgets every saved page, so the next person on this device starts clean.
  if (event.data && event.data.type === "trippr:clear") event.waitUntil(Promise.all([caches.delete(PAGES), caches.delete(SHARED)]));
});

const isStatic = (url) =>
  url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/") || /\.(woff2|png|svg|ico)$/.test(url.pathname) || url.pathname === "/manifest.webmanifest";

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function cacheFirst(request) {
  const cache = await caches.open(STATIC);
  const hit = await cache.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok) cache.put(request, response.clone());
  return response;
}

async function networkFirst(request, { navigate }) {
  const cache = await caches.open(PAGES);
  const network = fetch(request).then((response) => {
    if (response.ok && response.type === "basic") cache.put(request, response.clone());
    return response;
  });
  try {
    return await withTimeout(network, navigate ? PAGE_TIMEOUT_MS : PAGE_TIMEOUT_MS * 2);
  } catch {
    const saved = await cache.match(request, { ignoreVary: true });
    if (saved) return saved;
    if (!navigate) {
      // A slow network still wins if it answers eventually.
      return network;
    }
    try {
      return await network;
    } catch {
      return new Response(OFFLINE_HTML, { status: 503, headers: { "content-type": "text/html; charset=utf-8" } });
    }
  }
}

async function savedCover(request) {
  try {
    return await fetch(request);
  } catch (error) {
    const cache = await caches.open(COVERS);
    const exact = await cache.match(request.url);
    if (exact) return exact;
    const at640 = request.url.replace(/\/\d+px-([^/]+)$/, "/640px-$1");
    const fallback = at640 !== request.url ? await cache.match(at640) : undefined;
    if (fallback) return fallback;
    throw error;
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.hostname === COVER_HOST && request.destination === "image") {
    event.respondWith(savedCover(request));
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (isStatic(url)) {
    event.respondWith(cacheFirst(request));
    return;
  }
  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request, { navigate: true }));
    return;
  }
  // The app router's page data for client-side navigation (?_rsc=…).
  if (url.searchParams.has("_rsc") || request.headers.get("RSC") === "1") {
    event.respondWith(networkFirst(request, { navigate: false }));
  }
});

// Share to Gadaboo (the manifest's share_target): Android posts what was shared to /share. The files wait in a cache
// for the /share page (lib/share.ts reads and clears them), and the text and link go on in the address.
self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "POST") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname !== "/share") return;
  event.respondWith(
    (async () => {
      const next = new URL("/share", self.location.origin);
      try {
        const form = await request.formData();
        for (const key of ["title", "text", "url"]) {
          const value = form.get(key);
          if (typeof value === "string" && value.trim()) next.searchParams.set(key, value.trim().slice(0, 2000));
        }
        const files = form.getAll("files").filter((f) => typeof f !== "string").slice(0, 3);
        const cache = await caches.open(SHARED);
        for (const old of await cache.keys()) await cache.delete(old);
        await Promise.all(
          files.map((file, i) =>
            cache.put(`/shared-file/${i}`, new Response(file, { headers: { "content-type": file.type || "application/octet-stream", "x-name": encodeURIComponent(file.name || `file-${i}`) } })),
          ),
        );
        if (files.length) next.searchParams.set("files", String(files.length));
      } catch {
        // Whatever couldn't be read is left out; the page still opens.
      }
      return Response.redirect(next.href, 303);
    })(),
  );
});

// Web push (services/notify in the API): show the notice, and open its page when it is tapped.
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(
    self.registration.showNotification(data.title || "Gadaboo", {
      body: data.body || "",
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      // The same tag replaces the earlier notice instead of stacking up.
      ...(data.tag ? { tag: data.tag } : {}),
      data: { url: data.url || "/" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || "/", self.location.origin);
  event.waitUntil(
    (async () => {
      if (url.origin !== self.location.origin) return self.clients.openWindow(url.href);
      // Focus a window already on that page, else bring one of Gadaboo's windows there, else open a new one.
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const same = windows.find((w) => w.url === url.href);
      if (same) return same.focus();
      const ours = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (ours) {
        try {
          const moved = await ours.navigate(url.href);
          if (moved) return moved.focus();
        } catch {
          // A window this worker doesn't control can't be moved: open a new one instead.
        }
      }
      return self.clients.openWindow(url.href);
    })(),
  );
});
