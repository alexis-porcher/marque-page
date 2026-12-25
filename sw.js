// Hors ligne : l'application est servie depuis le téléphone, puis mise à jour en arrière-plan.
const C = 'app-v1', IMG = 'couvertures';
const FILES = ['./', 'app.js', 'style.css', 'zxing.js', 'zxing_reader.wasm', 'manifest.webmanifest', 'sofia-sans.woff2', 'sofia-sans-condensed.woff2', 'literata.woff2', 'icon-180.png', 'icon-192.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(C).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== C && x !== IMG).map(x => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET') return;
  if (u.origin === location.origin) {
    e.respondWith(caches.open(C).then(async c => {
      const hit = await c.match(r, { ignoreSearch: true });
      const net = fetch(r, { cache: 'no-cache' }).then(x => { if (x.ok) c.put(r, x.clone()); return x; });
      if (!hit) return net;
      e.waitUntil(net.catch(() => { }));
      return hit;
    }));
  } else if (r.destination === 'image') {
    e.respondWith(caches.open(IMG).then(async c => {
      const hit = await c.match(r.url);
      if (hit) return hit;
      const x = await fetch(r);
      if (x.ok || x.type === 'opaque') e.waitUntil(c.put(r.url, x.clone()).catch(() => { }));
      return x;
    }));
  }
});
