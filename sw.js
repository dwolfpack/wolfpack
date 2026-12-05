// Service worker for the installable web app (not used by the extension).
// App shell: cache-first. Everything else (Supabase, quotes): network only.
const CACHE = "wolfpack-1.2.0";
const SHELL = [
  "./", "./index.html", "./styles.css", "./app.js", "./config.js", "./theme.js", "./version.json",
  "./vendor/supabase.js", "./manifest.webmanifest",
  "./fonts/manrope-latin-500-normal.woff2", "./fonts/manrope-latin-600-normal.woff2",
  "./fonts/manrope-latin-700-normal.woff2", "./fonts/manrope-latin-800-normal.woff2",
  "./icons/icon-192.png", "./icons/wolf.svg", "./icons/icon-512.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  if (url.pathname.endsWith("/version.json")) return; // always fresh
  // Stale-while-revalidate for the shell so updates land on the next open.
  e.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const hit = await cache.match(e.request);
      const net = fetch(e.request).then((res) => {
        if (res.ok) cache.put(e.request, res.clone());
        return res;
      }).catch(() => hit);
      return hit || net;
    })
  );
});
