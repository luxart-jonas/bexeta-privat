// Service Worker: hält die App offline verfügbar (App-Shell-Cache).
// Bei jeder Änderung an App-Dateien VERSION erhöhen, damit Nutzer das Update bekommen.
const VERSION = 'rechnungs-app-v88';
const DATEIEN = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/db.js', 'js/steuer.js', 'js/zugferd.js', 'js/pdf.js', 'js/icc.js', 'js/designs.js', 'js/zip.js', 'js/qr.js', 'js/krypto.js', 'js/cloud.js', 'js/start.js', 'js/rechnung-lesen.js',
  'vendor/pdf-lib.min.js', 'vendor/fontkit.umd.min.js',
  'assets/fonts/Vera.ttf', 'assets/fonts/VeraBd.ttf', 'assets/fonts/DejaVuSerif.ttf', 'assets/fonts/DejaVuSerif-Bold.ttf',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];
self.addEventListener('install', (e) => e.waitUntil(caches.open(VERSION).then((c) => c.addAll(DATEIEN)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
// Netz zuerst (immer aktuelle Version), bei fehlender Verbindung aus dem Cache
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    try {
      const res = await fetch(e.request, { cache: 'no-cache' });
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    } catch {
      return (await cache.match(e.request, { ignoreSearch: true })) || (await cache.match('index.html'));
    }
  })());
});
