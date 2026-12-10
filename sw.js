// Bexeta läuft jetzt auf app.bexeta.de. Dieser Service Worker räumt die alte App auf bexeta.de ab.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) await caches.delete(k);
  await self.registration.unregister();
  for (const c of await self.clients.matchAll({ type: 'window' })) c.navigate('https://app.bexeta.de/');
})()));
