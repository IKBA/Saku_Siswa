const CACHE_NAME = 'saku-siswa-v15';
const ASSETS = [
  './',
  './index.html',
  './privacy.html',
  './style.css',
  './app.js',
  './manifest.json',
  './icon.png',
  './assets/js/qrcode.min.js',
  './assets/js/html5-qrcode.min.js'
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      );
    })
  );
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  // Hanya tangani GET dan abaikan request ke Supabase & Google Apps Script (selalu network-first untuk data live)
  if (
    e.request.method !== 'GET' ||
    e.request.url.includes('supabase.co') ||
    e.request.url.includes('script.google.com') ||
    e.request.url.includes('script.googleusercontent.com')
  ) {
    return;
  }

  e.respondWith(
    fetch(e.request)
      .then((response) => {
        if (response && response.ok && response.type !== 'opaque') {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(e.request, clone));
        }
        return response;
      })
      .catch(() => caches.match(e.request))
  );
});
