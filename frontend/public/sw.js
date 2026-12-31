// Offline till: keeps the app's own files so the till page opens again (F5, power cut) while the server is down.
// Only the page and its files; data comes from the till's own copy (IndexedDB). Network first, so updates arrive at once.
const CACHE = 'sku-pos-app';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  const key = e.request.mode === 'navigate' ? '/' : e.request;
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(key, copy)); }
    return r;
  }).catch(async () => (await caches.match(key)) ?? Response.error()));
});
