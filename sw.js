const CACHE = "balsabha-static-v2";
const ASSETS = ["./", "./index.html", "./styles.css", "./app.js", "./manifest.webmanifest", "./icon.svg"];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key)))));
  self.clients.claim();
});

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.hostname === "firestore.googleapis.com" || url.hostname.includes("googleapis.com") || url.hostname.includes("gstatic.com")) return;
  event.respondWith((async () => {
    try {
      const response = await fetch(event.request);
      if (response.ok && url.origin === self.location.origin) {
        try {
          await (await caches.open(CACHE)).put(event.request, response.clone());
        } catch (error) {
          console.error("Could not update the static cache", error);
        }
      }
      return response;
    } catch (error) {
      const cached = await caches.match(event.request);
      if (cached) return cached;
      return new Response("Offline and this page is not cached.", {
        status: 503,
        headers: { "Content-Type": "text/plain; charset=utf-8" }
      });
    }
  })());
});
