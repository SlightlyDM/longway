/* Long Way: keeps the app and any roads you've used available with no signal */
const APP = 'lw-app-__VERSION__';
const roads = async () => { const r = await (await caches.open('lw-meta')).match('active'); return caches.open(r ? await r.text() : 'lw-data'); };
const SHELL = ['./', 'index.html', 'app.css', 'app.js', 'nav.js', 'gpx.js', 'trips.js', 'style.js', 'router.js', 'worker.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png',
  'vendor/maplibre-gl.js', 'vendor/maplibre-gl.css', 'vendor/overpass-latin-400-normal.woff2', 'vendor/overpass-latin-600-normal.woff2', 'vendor/overpass-latin-800-normal.woff2',
  'fonts/Noto Sans Medium/0-255.pbf', 'fonts/Noto Sans Medium/256-511.pbf', 'fonts/Noto Sans Medium/8192-8447.pbf'];
self.addEventListener('install', e => e.waitUntil(caches.open(APP).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n.startsWith('lw-app-') && n !== APP).map(n => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url); if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (u.pathname.endsWith('/data/manifest.json')) return;                       // the app manages this one itself
  if (u.pathname.includes('/data/')) {
    if (u.search) return;                                                       // a download for saving: straight to the network
    e.respondWith(roads().then(async c => { const hit = await c.match(e.request); if (hit) return hit; const r = await fetch(e.request); if (r.ok) c.put(e.request, r.clone()); return r; }));
    return;
  }
  e.respondWith(caches.open(APP).then(async c => (await c.match(e.request, { ignoreSearch: true })) || fetch(e.request)));
});
