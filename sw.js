const CACHE = "kk-v31";
const ASSETS = ["./", "index.html", "styles.css", "app.js", "config.js", "icon.svg", "manifest.webmanifest", "fonts/OwnglyphPDH.ttf", "hobbies.js"];
self.addEventListener("install", e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS))));
self.addEventListener("activate", e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
));
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET") return;
  e.respondWith(caches.match(e.request).then(r => r || fetch(e.request)));
});
