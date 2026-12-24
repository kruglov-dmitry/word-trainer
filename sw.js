// Keeps a copy of the app so it opens without a connection. The publishing
// workflow replaces __VERSION__, which makes browsers fetch each new release.
const PREFIX = "word-trainer-";
const CACHE = `${PREFIX}__VERSION__`;
const FILES = [
  "./",
  "./styles.css",
  "./samples.js",
  "./matching.js",
  "./app.js",
  "./manifest.webmanifest",
  "./icons/icon-180.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  // Other sites on the same github.io address share this storage, so only
  // remove caches that belong to this app.
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names.filter((name) => name.startsWith(PREFIX) && name !== CACHE).map((name) => caches.delete(name))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") {
    return;
  }
  event.respondWith(
    caches
      .open(CACHE)
      .then((cache) => cache.match(event.request.mode === "navigate" ? "./" : event.request, { ignoreSearch: true }))
      .then((cached) => cached ?? fetch(event.request))
  );
});
