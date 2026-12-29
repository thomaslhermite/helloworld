// Hors ligne : réseau d'abord (3 s au plus), sinon la copie enregistrée.
const CACHE = 'habitudes-v55';
const FILES = ['./', 'style.css', 'app.js', 'core.js', 'recettes.js', 'party.js', 'sync.js', 'speech.js', 'manifest.webmanifest', 'confidentialite.html',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('habitudes-') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(e.request, { ignoreSearch: true });
    const network = fetch(e.request).then((res) => {
      if (res.ok) cache.put(url.origin + url.pathname, res.clone());
      return res;
    });
    if (!cached) return network;
    network.catch(() => {});
    const timeout = new Promise((r) => setTimeout(r, 3000, cached));
    return Promise.race([network.catch(() => cached), timeout]);
  })());
});

self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data.json(); } catch { /* message illisible : iOS exige quand même une notification */ }
  e.waitUntil(self.registration.showNotification(m.title ?? '50-50 Family', { body: m.body ?? '', tag: m.tag, icon: 'icons/icon-192.png', lang: 'fr' }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const [open] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (!open) return self.clients.openWindow('./');
    await open.focus();
    open.postMessage('accueil');
  })());
});
