// Cache only the public map shell. Never cache API calls or online map tiles.
const CACHE = "nr-offline-map-v1";
const FILES = [
  "map.html", "map-land.json", "newnet-theme.css", "newnet-theme.js", "style.css?v=14",
  "logo.png?v=2", "favicon.png", "geo.js", "config.js?v=2", "common.js?v=6",
  "vendor/supabase.js?v=1", "vendor/leaflet/leaflet.css", "vendor/leaflet/leaflet.js"
];
const urls = new Set(FILES.map(file => new URL(file, self.registration.scope).href));
const mapPage = new URL("map.html", self.registration.scope).href;
self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(async cache => {
    await cache.addAll([...urls].map(url => new Request(url, {cache:"reload"})));
    await self.skipWaiting();
  }));
});
self.addEventListener("activate", event => {
  event.waitUntil(self.clients.claim());
});
self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  const link = new URL(event.request.url);
  const key = event.request.mode === "navigate" && link.origin + link.pathname === mapPage
    ? mapPage : link.href;
  if (!urls.has(key)) return;
  event.respondWith(fetch(event.request).catch(async error => {
    const saved = await caches.open(CACHE).then(cache => cache.match(key));
    if (!saved) throw error;
    return saved;
  }));
});
