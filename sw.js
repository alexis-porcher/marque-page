// Hors ligne : l'application est servie depuis le téléphone, puis mise à jour en arrière-plan.
const C = 'app-v3', IMG = 'couvertures-2';
const FILES = ['./', 'app.js', 'style.css', 'zxing.js', 'zxing_reader.wasm', 'manifest.webmanifest', 'archivo.woff2', 'icon-180.png', 'icon-192.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(C).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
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
      return fetch(r);
    }));
  }
});
// La page signale les couvertures bien affichées : elles seules sont gardées pour le mode hors ligne.
self.addEventListener('message', e => {
  const u = e.data && e.data.keep;
  if (typeof u === 'string' && u.startsWith('https://')) e.waitUntil(caches.open(IMG).then(async c => { if (!(await c.match(u))) await c.put(u, await fetch(u, { mode: 'no-cors' })); }).catch(() => { }));
});
