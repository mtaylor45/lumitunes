// App-shell cache: the UI opens offline/instantly; API and media always go to the network.
const CACHE = 'lumitunes-v6';
const SHELL = [
  '/', '/lightwright.css', '/lightwright-ui.js', '/app.css', '/app.js', '/icons/sprite.svg', '/manifest.webmanifest', '/icons/icon.svg', '/icons/icon-192.png',
  '/js/core.js', '/js/icons.js', '/js/render.js',
  '/js/target.js',
  '/js/views/home.js', '/js/views/light.js', '/js/views/music.js', '/js/views/routines.js', '/js/views/settings.js', '/js/views/devices.js', '/js/views/ma.js', '/js/views/ma-music.js', '/js/views/about.js',
];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || /^\/(api|ws|media|art)\b/.test(url.pathname)) return;
  e.respondWith(fetch(e.request).then((res) => {
    const copy = res.clone();
    caches.open(CACHE).then((c) => c.put(e.request, copy));
    return res;
  }).catch(() => caches.match(e.request).then((r) => r || caches.match('/'))));
});
