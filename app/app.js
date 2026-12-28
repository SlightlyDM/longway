/* Long Way: the app itself */
/* global maplibregl, LW */
(() => {
'use strict';
const $ = id => document.getElementById(id), esc = LW.esc;
const store = { get(k, d) { try { const v = localStorage.getItem('lw.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } }, set(k, v) { try { localStorage.setItem('lw.' + k, JSON.stringify(v)); } catch { /* private mode */ } }, del(k) { try { localStorage.removeItem('lw.' + k); } catch { /* same */ } } };
const EXTRA = [0, 5, 10, 15, 20, 30, 45, 60, 75, 90, 120, 150, 180, 240], LOOPS = [30, 45, 60, 75, 90, 105, 120, 150, 180, 210, 240, 300, 360, 480];
const DEF = { weights: { curves: 1, hills: 1, quiet: 1, scenery: 1 }, avoid: { gravel: true, tolls: true, freeways: false, streets: true }, voice: true, bends: true, signs: true, hills: true, trips: true, look: 'auto', key: '' };
const S = { mode: 'go', from: null, to: null, extra: store.get('extra', 5), loop: store.get('loop', 6), toward: '', me: null, route: null, nav: null, busy: 0, fun: store.get('fun', false), set: Object.assign({}, DEF, store.get('set', {})), ratings: store.get('ratings', []), learned: null };
const demo = self.LW_DEMO || null;
let man, map, meM, toM, fromM, wk, reqId = 0, places = null, watch = null;
const wait = new Map();

/* ------------------------------------------------------------- files */
async function gunzip(u8) {
  if (u8[0] !== 0x1f || u8[1] !== 0x8b) return u8;
  return new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}
async function file(path) {
  if (demo && demo.files[path]) return gunzip(Uint8Array.from(atob(demo.files[path]), c => c.charCodeAt(0)));
  if (demo) return null;
  const r = await fetch(path); if (r.status === 404) return null; if (!r.ok) throw new Error('offline');
  return gunzip(new Uint8Array(await r.arrayBuffer()));
}
/* ----------------------------------------------------------- staying current
   Two things can change on the server: the app, and the road data.
   The app swaps itself in the moment it can do so without interrupting anything.
   Road data goes into a second store first, and only replaces the old one once it is all there. */
const VERSION = '__STAMP__', NEWS = 'New: trip recaps you can rate, stop signs ahead, and hills on the map.';
const META = 'lw-meta', dataName = async () => { const r = await (await caches.open(META)).match('active'); return r ? r.text() : 'lw-data'; };
const dataCache = async () => { if (demo || !('caches' in self)) return null; try { return await caches.open(await dataName()); } catch { return null; } };
async function useData(name) {                 // make this the live store and drop the others
  await (await caches.open(META)).put('active', new Response(name));
  for (const n of await caches.keys()) if (n.startsWith('lw-data') && n !== name) await caches.delete(n);
}
async function getManifest() {
  if (demo) return JSON.parse(new TextDecoder().decode(await file('data/manifest.json')));
  const url = 'data/manifest.json', c = await dataCache(), old = c && await c.match(url);
  if (old) return old.json();
  const r = await fetch(url, { cache: 'no-store' }); if (!r.ok) throw new Error('none'); if (c) await c.put(url, r.clone()); return r.json();
}
const busy = () => S.nav || S.busy || S.lost || S.dl || S.recap;
function reload() {                            // come back to the same screen
  try { sessionStorage.setItem('lw.form', JSON.stringify({ mode: S.mode, from: S.from, to: S.to, toward: S.toward })); } catch { /* starts fresh instead */ }
  location.reload();
}
function applyUpdate(now) {
  if (!S.upd || busy()) return; const idle = !S.route && $('search').hidden && $('settings').hidden && $('car').hidden && $('trips').hidden && !S.recap;
  if (now || (idle && (document.hidden || performance.now() < 20000))) return reload();
  if (!S.told) { S.told = true; toast('An update is ready', 'Restart', () => applyUpdate(true), 9000); }
}
function watchApp() {
  if (demo || !('serviceWorker' in navigator)) return; const had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (had || S.upd === false) { S.upd = true; applyUpdate(); } S.upd = S.upd || false; });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => { S.reg = r; }).catch(() => {});
  document.addEventListener('visibilitychange', () => { if (document.hidden) applyUpdate(); else checkUpdates(); });
  setInterval(checkUpdates, 15 * 60000); setTimeout(checkUpdates, 4000);
}
async function checkUpdates(asked) {
  if (demo || (!asked && Date.now() - (S.checked || 0) < 45000)) return; if (!navigator.onLine) { if (asked) toast('No signal. I’ll check again later.'); return; }
  S.checked = Date.now(); let found = false;
  try { if (S.reg) { await S.reg.update(); found = !!(S.reg.installing || S.reg.waiting) || !!S.upd; } } catch { /* next time */ }
  try { const j = await (await fetch('data/manifest.json', { cache: 'no-store' })).json(); if (man && j.build && j.build !== man.build) { found = true; await newRoads(j); } } catch { /* next time */ }
  if (asked) { if (S.upd) applyUpdate(true); else toast(found ? 'Getting the update' : 'You have the latest version'); }
}
async function newRoads(j) {
  S.newData = j; const name = 'lw-data-' + j.build;
  if (!store.get('saved', false)) {            // nothing big saved, so just start using the new roads
    if (busy() || S.route) return; await (await caches.open(name)).put('data/manifest.json', new Response(JSON.stringify(j))); await useData(name); return reload();
  }
  if (S.ready === j.build) return finishRoads();
  if (navigator.connection && navigator.connection.type === 'wifi' && !busy()) return stageRoads();
  if (!S.toldRoads) { S.toldRoads = true; toast('Newer road data is out. It downloads next time you’re on Wi-Fi.'); }
}
async function stageRoads() {
  const j = S.newData, name = 'lw-data-' + j.build, ctl = S.dl = { p: 0, stop: false, fresh: true }, ui = () => { if (!$('settings').hidden && $('s-off')) offlineUI(); }; ui();
  let bad = 1; try { await (await caches.open(name)).put('data/manifest.json', new Response(JSON.stringify(j))); bad = await fetchAll(allFiles(j), p => { ctl.p = p; ui(); }, ctl, name, j.build); } catch { /* the old roads stay in use */ }
  S.dl = null; ui(); if (!bad && !ctl.stop) { S.ready = j.build; await finishRoads(); } applyUpdate();
}
async function finishRoads() { if (!S.ready || S.nav || S.busy || S.route) return; await useData('lw-data-' + S.ready); reload(); }
const settle = () => { if (S.ready) finishRoads(); else applyUpdate(!S.route); };     // a trip just ended or was cleared

/* ------------------------------------------------------------ worker */
function ask(type, data) { const id = ++reqId; return new Promise((ok, no) => { wait.set(id, { ok, no }); wk.postMessage({ type, id, ...data }); }); }
function startWorker() {
  return new Promise(ok => {
    wk = demo && demo.worker ? new Worker(URL.createObjectURL(new Blob([demo.worker], { type: 'text/javascript' }))) : new Worker('worker.js');
    wk.onmessage = ({ data: m }) => {
      if (m.type === 'ready') return ok();
      if (m.type === 'progress') { if (m.id === S.busy) $('plan').style.setProperty('--p', m.f.toFixed(2)); return; }
      if (m.type === 'learned') { S.learned = m; return; }
      const w = wait.get(m.id); if (!w) return; wait.delete(m.id);
      if (m.type === 'error') { const e = new Error(m.error); e.detail = m.detail; w.no(e); } else w.ok(m);
    };
    wk.postMessage({ type: 'init', base: demo ? '' : new URL('./', location.href).href, man, bundle: demo && demo.files });
    pushPrefs();
  });
}
function pushPrefs() { wk.postMessage({ type: 'prefs', prefs: { weights: S.set.weights, avoid: S.set.avoid }, ratings: S.ratings }); }

/* --------------------------------------------------------------- map */
const night = () => { const l = S.set.look; if (l !== 'auto') return l === 'night'; const h = new Date().getHours() + new Date().getMinutes() / 60, m = new Date().getMonth(), late = m > 3 && m < 9 ? 20.3 : 18, early = m > 3 && m < 9 ? 6.4 : 7; return h >= late || h < early; };
function look() { const n = night(); if (S.isNight === n) return; S.isNight = n; document.documentElement.dataset.look = n ? 'night' : 'day'; if (map) map.setStyle(LW.mapStyle(n, S.fun), { diff: false }); }
const BLANK = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4XmNgYGBgAAAABQABGWkDzwAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));      // an empty picture, for squares with no hills
function initMap() {
  maplibregl.addProtocol('lw', async p => {
    const path = decodeURIComponent(p.url.slice(5)); let d = null;
    const h = path.match(/^data\/shade\/(\d+)\/(\d+)\/(\d+)/);
    if (h) { let d = null; if (((man.shade[h[1]] || {})[h[2]] || []).includes(+h[3])) try { d = await file(path); } catch { /* not saved */ } return { data: (d || BLANK).slice().buffer }; }
    const t = path.match(/^data\/map\/(\d+)\/(\d+)\/(\d+)/);
    if (t && !(man.map[t[1]] && man.map[t[1]][t[2]] && man.map[t[1]][t[2]].includes(+t[3]))) return { data: new ArrayBuffer(0) };
    try { d = await file(path); } catch { /* not saved and no signal: leave that square blank */ }
    return { data: d ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) : new ArrayBuffer(0) };
  });
  const b = man.bounds, home = { lon: -95.4613, lat: 30.1658 }, inB = p => p.lon > b[0] && p.lon < b[2] && p.lat > b[1] && p.lat < b[3];
  const last = store.get('view', null) || (inB(home) ? { ...home, z: 10 } : { lon: (b[0] + b[2]) / 2, lat: (b[1] + b[3]) / 2, z: demo ? 10.4 : 6 });
  LW.sources.bounds = b; LW.sources.shade = !!man.shade; LW.hills = S.set.hills; S.isNight = night(); document.documentElement.dataset.look = S.isNight ? 'night' : 'day';
  map = new maplibregl.Map({ container: 'map', style: LW.mapStyle(S.isNight, S.fun), center: [last.lon, last.lat], zoom: last.z, minZoom: 4.5, maxZoom: 18.5, attributionControl: false, pitchWithRotate: false, dragRotate: false, fadeDuration: 100 });
  self.LWmap = map; map.addControl(new maplibregl.AttributionControl({ compact: false }), 'bottom-left'); map.touchZoomRotate.disableRotation();
  map.on('moveend', () => { if (!S.nav && !S.recap) { const c = map.getCenter(); store.set('view', { lon: c.lng, lat: c.lat, z: map.getZoom() }); } });
  // press and hold to pick a spot
  let t = null; const off = () => { clearTimeout(t); t = null; };
  map.on('touchstart', e => { off(); if (S.nav || S.recap || e.points.length > 1) return; t = setTimeout(() => dropPin(e.lngLat), 550); });
  for (const ev of ['touchend', 'touchmove', 'touchcancel', 'move']) map.on(ev, off);
  map.on('touchstart', () => { S.touching = true; }); map.on('touchend', () => { S.touching = false; if (!S.pinLifted) S.pinLifted = Date.now(); });
  map.on('contextmenu', e => { if (!S.nav && !S.recap) dropPin(e.lngLat); }); map.on('styleimagemissing', e => LW.icon(map, e.id));
  map.on('dragstart', () => { if (S.nav) { S.free = true; document.body.classList.add('free'); } });
  setInterval(look, 60000);
}
const wide = () => innerWidth >= 800 || (innerWidth > innerHeight && innerHeight < 560);
function marker(cls, html = '') { const d = document.createElement('div'); d.className = cls; d.innerHTML = html; return d; }
function sheetSize() { requestAnimationFrame(() => { if (S.nav) document.documentElement.style.setProperty('--sign', $('sign').getBoundingClientRect().bottom + 'px'); const e = $(S.nav ? 'dash' : S.recap ? 'recap' : 'sheet'); document.documentElement.style.setProperty('--sheet', e.offsetHeight + 'px'); }); }
function drawRoute(r) {
  const f = [];
  if (r) {
    let cur = null;
    for (const s of r.segs) {
      const lv = Math.round(Math.min(.85, s.f) * 12) / 12;
      if (!cur || cur.lv !== lv) { cur = { lv, a: s.a, b: s.b }; f.push(cur); } else cur.b = s.b;
    }
  }
  const data = { type: 'FeatureCollection', features: f.filter(q => q.b > q.a).map(q => { const c = []; for (let i = q.a; i <= q.b; i++) c.push([r.xy[2 * i], r.xy[2 * i + 1]]); return { type: 'Feature', properties: { f: q.lv }, geometry: { type: 'LineString', coordinates: c } }; }) };
  LW.sources.route = data; const s = map.getSource('route'); if (s) s.setData(data);
}
function fit(r) {
  let w = 180, e = -180, s = 90, n = -90; for (let i = 0; i < r.xy.length; i += 2) { w = Math.min(w, r.xy[i]); e = Math.max(e, r.xy[i]); s = Math.min(s, r.xy[i + 1]); n = Math.max(n, r.xy[i + 1]); }
  sheetSize(); setTimeout(() => { const side = wide(); map.fitBounds([[w, s], [e, n]], { padding: side ? { left: 440, top: 30, right: 80, bottom: 30 } : { left: 36, right: 36, top: 88, bottom: Math.min($('sheet').offsetHeight + 20, innerHeight * .6) }, duration: 700, bearing: 0, pitch: 0 }); }, 60);
}

/* ---------------------------------------------------------- location */
function locate(quiet) {
  if (demo || S.sim) return Promise.resolve(S.me);
  if (!navigator.geolocation) { if (!quiet) toast('This browser has no location access'); return Promise.resolve(null); }
  return new Promise(ok => {
    if (S.me && Date.now() - S.me.t < 15000) ok(S.me); else setTimeout(() => ok(S.me), 9000);
    if (watch === null) watch = navigator.geolocation.watchPosition(p => {
      const c = p.coords; onFix({ lat: c.latitude, lon: c.longitude, speed: c.speed, heading: Number.isFinite(c.heading) ? c.heading : null, acc: c.accuracy, t: Date.now() }); ok(S.me);
    }, e => { if (e.code === 1) { navigator.geolocation.clearWatch(watch); watch = null; if (!quiet) toast('Location is blocked. Allow it for this app in Chrome’s site settings.'); ok(null); } }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
  });
}
function onFix(f) {
  if (f.acc > 120 && S.me && !demo) return;
  const p = S.me;
  if (f.heading == null && p) { const d = LW.hav(p.lat, p.lon, f.lat, f.lon); f.heading = d > 6 ? LW.bearing(p.lat, p.lon, f.lat, f.lon) : p.heading; if (f.speed == null) f.speed = Math.min(60, d / Math.max(.5, (f.t - p.t) / 1000)); }
  S.me = f; if (S.nav && !S.sim) T.add(f);
  if (S.nav) navFix(f); else place(f.lat, f.lon, f.heading);
}
function place(lat, lon, h) {
  if (!meM) meM = new maplibregl.Marker({ element: marker('me', '<svg viewBox="0 0 24 24"><path d="M12 2.500 19.500 20.500 12 16.500 4.500 20.500z"/></svg>'), rotationAlignment: 'map', pitchAlignment: 'map' }).setLngLat([lon, lat]).addTo(map);
  meM.setLngLat([lon, lat]).setRotation(h || 0);
}

/* ---------------------------------------------------------- planning */
const names = { nodata: 'No road data for that area yet.', offline: 'No signal, and this area isn’t saved on your phone.', nostart: 'The start isn’t close to any road I know.', noend: 'The destination isn’t close to any road I know.', noroute: 'I couldn’t find a way there on these roads.' };
async function plan(another) {
  if (S.busy) return;
  const loop = S.mode === 'loop';
  if (!loop && !S.to) return openSearch('to');
  let from = S.from;
  if (!from) { const m = await locate(); if (!m) { toast('Pick a starting point, or allow location'); return openSearch('from'); } from = { lat: m.lat, lon: m.lon }; }
  const extra = (loop ? LOOPS[S.loop] : EXTRA[S.extra]) * 60;
  const p = ask('plan', { from: { lat: from.lat, lon: from.lon }, to: S.to && { lat: S.to.lat, lon: S.to.lon }, loop, extra, toward: loop && S.toward !== '' ? +S.toward : null, another: !!another, key: navigator.onLine ? S.set.key : '' });
  S.busy = reqId; const btn = $('plan'); btn.classList.add('busy'); btn.style.setProperty('--p', 0); btn.textContent = another ? 'Looking for another' : 'Finding the good roads';
  try {
    const { route } = await p; route.loop = loop; route.name = loop ? 'home' : S.to.name; route.from = from; route.to = loop ? from : S.to; S.route = route; if (!loop) remember(S.to, 'to');
    drawRoute(route); showResult(); buttons(); labels(); fit(route); ends();
  } catch (e) { console.error(e.message, e.detail || ''); toast(names[e.message] || 'Something went wrong planning that. Try again.'); }
  finally { S.busy = 0; btn.classList.remove('busy'); buttons(); if (S.replan) { S.replan = false; plan(); } }
}
function ends() {
  if (toM) { toM.remove(); toM = null; } if (fromM) { fromM.remove(); fromM = null; }
  const t = S.mode === 'go' ? S.to : null; if (t) toM = new maplibregl.Marker({ element: marker('pin') }).setLngLat([t.lon, t.lat]).addTo(map);
  if (S.from) fromM = new maplibregl.Marker({ element: marker('pin a') }).setLngLat([S.from.lon, S.from.lat]).addTo(map);
}
function buttons() {
  const row = $('go-row'), r = S.route; document.body.classList.toggle('planned', !!r);
  row.innerHTML = r ? `<button class="plain" id="another">Another</button>${demo ? '' : '<button class="plain" id="tocar" aria-label="Send to car"><svg viewBox="0 0 24 24"><path d="M5 11l1.600-4.600A2 2 0 0 1 8.500 5h7a2 2 0 0 1 1.900 1.400L19 11M4 11h16v6H4zM6 17v2M18 17v2M7.500 14h.01M16.500 14h.01"/></svg><span>Car</span></button>'}<button class="primary" id="start">Start</button>` : `<button id="plan" class="primary">${S.mode === 'loop' ? 'Find a loop' : 'Find my route'}</button>`;
  if (r) { row.insertAdjacentHTML('beforeend', '<button id="plan" class="primary" hidden></button>'); $('another').onclick = () => { $('plan').hidden = false; hideGo(); plan(true); }; $('start').onclick = () => start(!!demo); if ($('tocar')) $('tocar').onclick = () => store.get('carSet', false) ? sendToCar() : carPage(); }
  $('plan').onclick = () => plan(); sheetSize();
}
const hideGo = () => { for (const k of ['another', 'tocar', 'start']) if ($(k)) $(k).hidden = true; };
function stale() { S.route = null; $('result').hidden = true; if (map) drawRoute(null); buttons(); }
function showResult() {
  const r = S.route, el = $('result'), mi = m => (m / 1609.344), fun = mi(r.funMeters), tot = mi(r.meters), add = r.directSeconds ? r.seconds - r.directSeconds : 0;
  const arr = new Date(Date.now() + (r.seconds + r.trafficDelay) * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  let h = `<div class="big"><b>${LW.dur(r.seconds + r.trafficDelay)}</b><span>${tot.toFixed(tot < 10 ? 1 : 0)} mi${r.loop ? '' : ', arrive ' + arr}</span></div>`;
  h += '<svg id="prof" aria-label="Elevation along the trip, colored by how fun the road is"></svg>';
  h += `<p>${fun < .5 ? 'No standout roads' : `<b>${fun.toFixed(fun < 10 ? 1 : 0)} mi</b> of good road`}${r.loop ? '' : add < 45 ? ', the quickest way there' : `, ${LW.dur(add)} longer than the quickest way`}${r.climb * 3.281 > 400 ? `, ${(Math.round(r.climb * 3.281 / 50) * 50).toLocaleString()} ft of climbing` : ''}.</p>`;
  if (r.best.length) h += `<div class="roads">${r.best.slice(0, 5).map(b => `<span>${/^[A-Z]{1,3}[- ]?\d/.test(b.name) ? LW.shield(b.name) : '<b>' + esc(b.name) + '</b>'} ${mi(b.m).toFixed(mi(b.m) < 10 ? 1 : 0)} mi</span>`).join('')}</div>`;
  const spare = r.loop ? r.budget - r.seconds : r.budget - add;
  const notes = [];
  if (r.budget > 600 && spare > r.budget * .35) notes.push(`${LW.dur(spare)} left over. Nothing else nearby was worth the drive.`);
  if (r.gravel > 300) notes.push(`<b>${mi(r.gravel).toFixed(1)} mi is unpaved.</b>`);
  else if (r.unknownSurface > 1600) notes.push(`${mi(r.unknownSurface).toFixed(0)} mi has no surface on record and could be gravel.`);
  if (r.toll) notes.push('Includes a toll road.');
  if (r.partial) notes.push('Parts of the map weren’t saved, so there may be better roads.');
  const t = r.traffic;
  if (t) { if (t.error) notes.push(t.error === 'key' ? 'TomTom didn’t accept your traffic key. Check it in Settings.' : 'Couldn’t reach live traffic, so this uses typical traffic.'); else if (t.closed) notes.push('Routed around a closed road.'); else if (t.dodged > 120) notes.push(`Went around ${LW.dur(t.dodged)} of traffic.`); else if (t.delay > 120) notes.push(`Includes ${LW.dur(t.delay)} of traffic.`); }
  if (notes.length) h += `<p class="note">${notes.join(' ')}</p>`;
  el.innerHTML = h; el.hidden = false; $('plan').hidden = true; profile($('prof'), r);
}
function profile(svg, r, tall, base = 14) {
  const D = r.meters || 1, z = r.ele.map(e => e[1]), lo = Math.min(...z), hi = Math.max(...z), flat = hi - lo < 25, W = svg.clientWidth || 330, H = tall || (flat ? 22 : 46); svg.style.height = H + 'px';
  const x = m => m / D * W, y = v => flat ? 0 : 4 + (H - 4 - base) * (1 - (v - lo) / (hi - lo));
  const at = m => LW.eleAt(r, m);
  let s = '', cur = null; const bars = [];
  for (const g of r.segs) { const c = LW.funColor(g.f); if (cur && cur.c === c) cur.b = r.cum[g.b]; else bars.push(cur = { c, a: r.cum[g.a], b: r.cum[g.b] }); }
  for (const b of bars) { const n = Math.max(1, Math.round((x(b.b) - x(b.a)) / 4)); let p = `M${x(b.a).toFixed(1)} ${H}`; for (let i = 0; i <= n; i++) { const m = b.a + (b.b - b.a) * i / n; p += `L${x(m).toFixed(1)} ${y(at(m)).toFixed(1)}`; } s += `<path d="${p}L${(x(b.b) + .4).toFixed(1)} ${H}z" fill="${b.c}" stroke="none"/>`; }
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.innerHTML = s;
}
function hillRibbon(r) {                       // the whole trip along the bottom while driving
  const el = $('ribbon'), v = el.querySelector('svg'); el.classList.toggle('flat', Math.max(...r.ele.map(e => e[1])) - Math.min(...r.ele.map(e => e[1])) < 25); profile(v, r, el.classList.contains('flat') ? 12 : 34, 6); v.style.height = ''; el.lastElementChild.style.left = 0;
}

/* ----------------------------------------------------------- driving */
let voice = null;
function speak(t) {
  S.lastSaid = t; if (!S.set.voice || !('speechSynthesis' in self)) return;
  const u = new SpeechSynthesisUtterance(t); if (!voice) voice = speechSynthesis.getVoices().find(v => v.lang === 'en-US' && v.localService) || null; if (voice) u.voice = voice; u.lang = 'en-US'; u.rate = 1.02;
  speechSynthesis.speak(u);
}
let lock = null;
const awake = async () => { try { lock = await navigator.wakeLock.request('screen'); } catch { /* older phone: screen may dim */ } };
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.nav) awake(); });
function start(sim, r = S.route, keep) {
  if (!r) return; S.trip = r; S.nav = new LW.Nav(r, { signs: S.set.signs }); S.free = false; S.shown = { at: 0 }; S.lostAt = 0; S.sim = sim ? { at: 0, v: 0, k: 4 } : null;
  if (!keep) { S.endBy = Date.now() + r.seconds * 1000; const s1 = r.steps[1]; speak(LW.speakable(r.steps[0].text + (s1.at < 200 && s1.type !== 'arrive' ? ', then ' + s1.text[0].toLowerCase() + s1.text.slice(1) : ''))); awake(); }
  document.body.classList.add('drive'); document.body.classList.remove('free'); if (!sim && !demo) T.begin(r); hillRibbon(r);
  $('sign').classList.remove('re'); drawRoute(r); sheetSize(); menu(); save();
  if (sim) { clearInterval(S.simT); S.simT = setInterval(simStep, 1000); simStep(); }
  else { locate().then(m => { if (m) navFix(m); }); clearInterval(S.trafficT); S.trafficT = setInterval(checkTraffic, 300000); saveAround(r); }
  if (!S.raf) S.raf = requestAnimationFrame(frame);
}
// out of the driving view in one step: easing out of it could be cut short and leave the map off center
const level = () => { map.stop(); map.jumpTo({ pitch: 0, bearing: 0, padding: { top: 0, bottom: 0, left: 0, right: 0 } }); };
function menu() {
  $('d-mute').textContent = S.set.voice ? 'Mute' : 'Unmute'; $('d-direct').textContent = S.trip && S.trip.loop ? 'Head home' : 'Go direct';
  if (S.sim) { $('d-direct').textContent = `Speed ${S.sim.k}×`; } $('d-end').textContent = 'End';
}
function save() { if (S.sim || demo) return; const r = S.trip; store.set('trip', { save: r.save, name: r.name, loop: r.loop, to: r.to, from: r.from, budget: r.budget, t: Date.now() }); }
function end() {
  clearInterval(S.simT); clearInterval(S.trafficT); S.nav = null; S.sim = null; S.trip = null; document.body.classList.remove('drive', 'free'); $('bend').hidden = true; $('ahead').hidden = true; store.del('trip'); const drove = T.finish();
  if (lock) { lock.release().catch(() => {}); lock = null; } if ('speechSynthesis' in self) speechSynthesis.cancel();
  level();
  if (S.route) { drawRoute(S.route); fit(S.route); showResult(); } else drawRoute(null); buttons(); if (demo) return;
  drove.then(m => { if (S.nav) return; if (m && m.meters > 2400) T.open(m.id, 'drive'); else if (m) toast('Trip saved', 'Recap', () => T.open(m.id, 'drive')); checkUpdates(); applyUpdate(); });
}
function navFix(f) {
  const u = S.nav.update(f); S.u = u; const st = u.step;
  if (u.snap) S.target = { at: u.pos, v: u.speed, t: performance.now() }; else S.target = { raw: f, t: performance.now() };
  if (u.offRoute && !S.done) { lost(f); } else if (!S.lost) {
    $('sign').classList.remove('re');
    const [n, un] = LW.dist(u.to); $('sign-arrow').innerHTML = LW.arrow(st);
    $('sign-dist').innerHTML = u.done ? 'Arrived' : `${n}<small>${un}</small>`;
    $('sign-road').textContent = u.done ? (S.trip.loop ? 'Back where you started' : S.trip.name || '') : st.type === 'arrive' ? (S.trip.loop ? 'Back where you started' : S.trip.name || 'Destination') : st.road || st.text;
    $('sign-then').hidden = !u.then; if (u.then) $('sign-then').innerHTML = 'Then ' + LW.arrow(u.then);
  }
  for (const s of u.say) speak(s); const sg = Math.round($('sign').getBoundingClientRect().bottom); if (sg !== S.signH) { S.signH = sg; document.documentElement.style.setProperty('--sign', sg + 'px'); }
  const b = S.set.bends && u.bend && !S.lost ? u.bend : null; $('bend').hidden = !b;
  if (b) { $('bend').className = 'drive-only ' + (b.side === 'left' ? 'l' : 'r'); $('bend').innerHTML = b.hairpin ? '<svg viewBox="0 0 48 48"><path d="M14 44V18a9 9 0 0 1 18 0v14M24 26l8 9 8-9"/></svg>' : '<svg viewBox="0 0 48 48"><path d="M16 44V26q0-8 8-8h14M29 8l10 10-10 10"/></svg>'; }
  const left = u.timeLeft + (S.trip.trafficDelay || 0) * (u.left / Math.max(1, S.trip.meters));
  $('eta-time').textContent = u.done ? 'Done' : new Date(Date.now() + left * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const [ld, lu] = LW.dist(u.left); const z = S.trip.ele[0] && S.trip.ele.some(e => e[1] > 0) && !u.offRoute ? Math.round(LW.eleAt(S.trip, u.pos) * 3.28084 / 10) * 10 : null; $('eta-left').innerHTML = u.done ? '' : `<span>${LW.dur(left)}, ${ld} ${lu}</span>${z === null ? '' : `<span>At ${z.toLocaleString('en-US')} ft</span>`}`;
  const mph = Math.round(u.speed * 2.237), lm = u.seg && u.seg.posted && !S.lost && !u.offRoute ? u.seg.mph : 0; $('spd').textContent = mph; $('lim').hidden = !lm; if (lm) $('lim').lastElementChild.textContent = lm; $('gauge').classList.toggle('over', !!lm && mph >= lm + 5);
  const st2 = S.set.signs && !S.lost ? u.stop : null, A = $('ahead'); A.hidden = !st2; if (st2) { if (A.dataset.k !== st2.kind) { A.dataset.k = st2.kind; A.firstElementChild.innerHTML = LW.stopSign(st2.kind); } const [dn, du] = LW.dist(st2.to); A.lastElementChild.textContent = st2.to < 25 ? 'Here' : `${dn} ${du}`; }
  $('ribbon').lastElementChild.style.left = Math.min(100, u.pos / S.trip.meters * 100) + '%';
  if (u.done && !S.done) { S.done = true; setTimeout(() => { S.done = false; if (S.nav) end(); }, 9000); }
}
async function lost(f) {
  if (S.lost || Date.now() - S.lostAt < 6000) return; S.lost = true;
  $('sign').classList.add('re'); $('sign-dist').textContent = 'Rerouting'; $('sign-road').textContent = 'Finding the way back to the good part'; $('sign-then').hidden = true;
  const old = S.trip, seg = S.nav.segAt(S.nav.pos), frac = 1 - S.nav.pos / old.meters;
  const go = async r => { Object.assign(r, { name: old.name, loop: old.loop, to: old.to, from: old.from, budget: old.budget }); S.route = r; start(false, r, true); speak('Rerouting. ' + (r.steps[1] ? LW.speakable(`In ${LW.sayDist(r.steps[1].at)}, ${r.steps[1].text[0].toLowerCase() + r.steps[1].text.slice(1)}`) : '')); };
  const me = { lat: f.lat, lon: f.lon };
  try { await go((await ask('rejoin', { from: me, heading: f.heading, seg })).route); }
  catch { try { const p = old.to; await go((await ask('plan', { from: me, heading: f.heading, to: { lat: p.lat, lon: p.lon }, loop: false, extra: Math.max(0, (old.budget || 0) * frac * (old.loop ? .6 : 1)) })).route); } catch (e) { console.error(e.message); $('sign-road').textContent = 'No roads saved here yet. Keep going and I’ll keep trying.'; } }
  finally { S.lost = false; S.lostAt = Date.now(); }
}
async function direct() {
  if (S.sim) { S.sim.k = S.sim.k >= 8 ? 1 : S.sim.k * 2; menu(); return; }
  const f = S.me, old = S.trip; if (!f || S.lost) return; S.lost = true; toast('Switching to the quickest way');
  try { const { route: r } = await ask('plan', { from: { lat: f.lat, lon: f.lon }, heading: f.heading, to: { lat: old.to.lat, lon: old.to.lon }, loop: false, extra: 0, key: navigator.onLine ? S.set.key : '' }); Object.assign(r, { name: old.name, loop: old.loop, to: old.to, from: old.from, budget: 0 }); S.route = r; start(false, r, true); } catch (e) { toast(names[e.message] || 'Couldn’t work out a new route'); }
  finally { S.lost = false; }
}
async function checkTraffic() {
  if (!S.set.key || !navigator.onLine || !S.nav || S.sim || S.lost) return;
  try {
    const t = await ask('traffic', { key: S.set.key, route: S.trip }), was = S.trip.trafficDelay || 0; if (!S.nav) return; S.trip.trafficDelay = t.delay;
    if (t.closed || t.delay - was > 240) toast(t.closed ? 'Road closed ahead' : `${LW.dur(t.delay)} of traffic ahead`, 'Go around', async () => {
      const f = S.me, o = S.trip, frac = 1 - S.nav.pos / o.meters; const { route: r } = await ask('plan', { from: { lat: f.lat, lon: f.lon }, heading: f.heading, to: { lat: o.to.lat, lon: o.to.lon }, loop: false, extra: (o.budget || 0) * frac * (o.loop ? .6 : 1), delays: t.map });
      Object.assign(r, { name: o.name, loop: o.loop, to: o.to, from: o.from, budget: o.budget }); S.route = r; start(false, r, true);
    }, 20000);
  } catch { /* try again in five minutes */ }
}
function simStep() {
  const s = S.sim, r = S.trip; if (!s || !r) return; const g = r.segs[S.nav.segAt(s.at)], L = Math.max(1, r.cum[g.b] - r.cum[g.a]), t = r.tcum[g.b] - r.tcum[g.a];
  const v = t > 0 ? Math.min(38, Math.max(6, L / t)) : 12; s.v = s.v * .5 + v * .5; s.at = Math.min(r.meters, s.at + s.v * s.k); const p = S.nav.point(s.at);
  S.nav.speed = s.v; onFix({ lat: p.lat, lon: p.lon, heading: p.h, speed: s.at >= r.meters ? 0 : s.v, acc: 5, t: Date.now() });
}
// glide between GPS fixes along the road so the map doesn't hop once a second
let lastDraw = 0;
function frame(ts) {
  S.raf = null; if (!S.nav) return; S.raf = requestAnimationFrame(frame);
  if (ts - lastDraw < 33 || !S.target) return; const dt = Math.min(.2, (ts - lastDraw) / 1000); lastDraw = ts;
  let p; const T = S.target, sh = S.shown;
  if (T.raw) p = { lat: T.raw.lat, lon: T.raw.lon, h: T.raw.heading || sh.h || 0 };
  else { const want = Math.min(S.trip.meters, T.at + T.v * (S.sim ? S.sim.k : 1) * Math.min(1.5, (performance.now() - T.t) / 1000)); sh.at = Math.abs(want - sh.at) > 400 ? want : sh.at + (want - sh.at) * Math.min(1, dt * 5); p = S.nav.point(sh.at); const q = S.nav.point(Math.min(S.trip.meters, sh.at + 18 + T.v)); p.v = LW.bearing(p.lat, p.lon, q.lat, q.lon); if (LW.hav(p.lat, p.lon, q.lat, q.lon) < 4) p.v = p.h; }
  const h = p.v === undefined ? p.h : p.v; sh.h = sh.h === undefined ? h : sh.h + LW.norm(h - sh.h) * Math.min(1, dt * 3.2);
  place(p.lat, p.lon, p.h);
  if (S.free) return;
  const v = S.u ? S.u.speed : 10, near = S.u && S.u.to < 220, z = near ? 16.4 : 16.2 - Math.min(2, v / 16); sh.z = sh.z === undefined ? z : sh.z + (z - sh.z) * Math.min(1, dt * .9);
  const land = wide(), dash = $('dash').offsetHeight;
  map.jumpTo({ center: [p.lon, p.lat], bearing: sh.h, zoom: sh.z, pitch: 48, padding: land ? { left: 420, top: innerHeight * .35, bottom: 10, right: 0 } : { top: innerHeight * .42, bottom: dash * .75, left: 0, right: 0 } });
}
async function thumb(v) {
  if (!S.nav) return; const b = $(v > 0 ? 't-up' : 't-dn'); b.classList.add('hit'); setTimeout(() => b.classList.remove('hit'), 500); if (navigator.vibrate) navigator.vibrate(30);
  const { r } = await ask('rate', { v, seg: S.nav.segAt(S.nav.pos) }), undo = addRating(r);
  toast(`${r.name}: ${v > 0 ? 'more like this' : 'less like this'}`, 'Undo', undo);
}
function addRating(r) {                        // the newest opinion wins on any road it covers. v 0 just clears
  const old = S.ratings, mine = new Set(r.keys); S.ratings = old.flatMap(q => { const keys = q.keys.filter(k => !mine.has(k)), left = keys.length / q.keys.length; return left === 1 ? [q] : !keys.length || (left < .5 && (q.m || 0) < 4000) ? [] : [{ ...q, keys, m: Math.round((q.m || 0) * left) }]; });
  if (r.v) S.ratings = S.ratings.concat(r); store.set('ratings', S.ratings); pushPrefs(); return () => { S.ratings = old; store.set('ratings', old); pushPrefs(); };
}

/* ------------------------------------------------------------- trips */
const T = LW.Trips({ S, ask, toast: (...a) => toast(...a), marker, map: () => map, drawRoute: r => drawRoute(r), wide, sheetSize, addRating, back() { sheetSize(); if (S.route) { drawRoute(S.route); fit(S.route); } else { drawRoute(null); const v = store.get('view', null); if (v) map.jumpTo({ center: [v.lon, v.lat], zoom: v.z }); } ends(); if (!demo) applyUpdate(); } });

/* ------------------------------------------------------------ search */
let field = 'to', timer = 0, seq = 0;
function openSearch(f) {
  field = f; $('search').hidden = false; $('q').value = ''; $('q').placeholder = f === 'to' ? 'Town, address or place' : 'Start from'; $('q').focus(); hits('');
}
// destinations and starting points are remembered separately, newest first
const RKEY = f => f === 'from' ? 'recentFrom' : 'recent', recents = f => store.get(RKEY(f), []);
const samePlace = (a, b) => a.name === b.name || LW.hav(a.lat, a.lon, b.lat, b.lon) < 60;
function remember(p, f) { if (!p) return; store.set(RKEY(f), [{ name: p.name, sub: p.sub, lat: p.lat, lon: p.lon }, ...recents(f).filter(r => !samePlace(r, p))].slice(0, 12)); }
function forget(p, f) { store.set(RKEY(f), recents(f).filter(r => !samePlace(r, p))); chips(); }
function chips() {                           // quick picks on the main screen
  const el = $('recent'), r = S.mode === 'go' && !S.to && !S.route ? recents('to').slice(0, 6) : [];
  el.innerHTML = r.length ? '<span>Recent</span>' + r.map((p, i) => `<button data-i="${i}">${esc(p.name)}</button>`).join('') : ''; el.hidden = !r.length;
  el.querySelectorAll('button').forEach(b => { b.onclick = () => { field = 'to'; choose(r[b.dataset.i]); }; });
}
function choose(p) {
  $('search').hidden = $('pin').hidden = true; if (field === 'to') { S.to = p; S.mode = 'go'; } else S.from = p;
  remember(p, field); stale(); labels(); ends(); if (p) map.easeTo({ center: [p.lon, p.lat], zoom: Math.max(map.getZoom(), 9.5), duration: 500 });
}
function list(items, none) {
  const ul = $('hits'); ul.innerHTML = items.map((p, i) => p.head ? `<li class="head"><span>${esc(p.head)}</span><button class="wipe">Clear all</button></li>` : `<li><button class="hit" data-i="${i}"><b>${esc(p.name)}</b>${p.sub ? `<span>${esc(p.sub)}</span>` : ''}</button>${p.rec ? `<button class="x" data-x="${i}" aria-label="Remove ${esc(p.name)}"><svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7 7 17"/></svg></button>` : ''}</li>`).join('') || `<li class="none">${none || ''}</li>`;
  if (items.length && none && items.some(p => p.rec)) ul.insertAdjacentHTML('beforeend', `<li class="none">${none}</li>`);
  const w = ul.querySelector('.wipe'); if (w) w.onclick = () => { const old = recents(field), k = RKEY(field); store.set(k, []); chips(); hits(''); toast('Recents cleared', 'Undo', () => { store.set(k, old); chips(); hits(''); }); };
  ul.querySelectorAll('.x').forEach(b => { b.onclick = () => { forget(items[b.dataset.x], field); hits(''); }; });
  ul.querySelectorAll('.hit').forEach(b => { b.onclick = () => { const p = items[b.dataset.i]; if (p.find) return lookup(p.find); choose(p.me ? null : { name: p.name, lat: p.lat, lon: p.lon, sub: p.sub }); }; });
}
const KIND = { park: 'Park', lake: 'Lake', peak: 'Peak', view: 'Viewpoint', city: 'City', town: 'Town', village: 'Village', hamlet: 'Community', suburb: 'Neighborhood', neighbourhood: 'Neighborhood', locality: 'Place' };
// second address service, only asked when you press search (its rules don't allow lookups on every keystroke)
async function lookup(q) {
  const b = man.bounds; list([], 'Searching');
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=jsonv2&limit=8&addressdetails=1&viewbox=${b[0]},${b[3]},${b[2]},${b[1]}&bounded=1`), j = await r.json();
    list(j.map(f => { const a = f.address || {}, st = [a.house_number, a.road].filter(Boolean).join(' '), name = f.name || st || f.display_name.split(',')[0]; return { name, sub: [f.name && st !== name ? st : '', a.city || a.town || a.village || a.county].filter(x => x && x !== name).join(', '), lat: +f.lat, lon: +f.lon }; }), 'Nothing found. Try the town name, or press and hold on the map.');
  } catch { list([], 'Couldn’t reach address search. Towns and parks still work.'); }
}
async function hits(q) {
  const my = ++seq, base = field === 'from' && !demo ? [{ name: 'My location', me: true }] : []; q = q.trim();
  if (!q) {
    const c = S.me || (S.from || null), r = recents(field).map(p => { const d = c && LW.hav(c.lat, c.lon, p.lat, p.lon) / 1609; return { ...p, rec: true, sub: [(p.sub || '').replace(/,? ?[\d.]+ mi away$/, ''), d === null ? '' : `${d < 10 ? d.toFixed(1) : Math.round(d)} mi away`].filter(Boolean).join(', ') }; });
    if (r.length) return list([...base, { head: 'Recent' }, ...r]);
  }
  if (!q) return list(base, demo ? 'Try Ordino, Canillo or Soldeu' : 'Type a town, park, road or street address. Or press and hold anywhere on the map.');
  const ll = q.match(/^(-?\d+\.\d+)[, ]+(-?\d+\.\d+)$/); if (ll) return list([{ name: `${ll[1]}, ${ll[2]}`, lat: +ll[1], lon: +ll[2] }]);
  if (!places) places = JSON.parse(new TextDecoder().decode((await file('data/places.json')) || new Uint8Array([91, 93])));
  const n = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''), k = n(q), c = S.me || { lat: map.getCenter().lat, lon: map.getCenter().lng };
  const near = p => { const d = LW.hav(c.lat, c.lon, p[3], p[2]) / 1609; return `${KIND[p[1]] || 'Place'}, ${d < 10 ? d.toFixed(1) : Math.round(d)} mi away`; };
  const local = []; for (const p of places) { const m = n(p[0]), i = m.indexOf(k); if (i === 0 || (i > 0 && m[i - 1] === ' ')) local.push({ p, s: (i ? 2 : 0) + LW.hav(c.lat, c.lon, p[3], p[2]) / 4e5 + ['city', 'town', 'park'].indexOf(p[1]) * -.2 }); }
  const loc = local.sort((a, b) => a.s - b.s).slice(0, 6).map(({ p }) => ({ name: p[0], sub: near(p), lat: p[3], lon: p[2] }));
  const none = 'Nothing by that name within 20 miles of the map’s center. Try adding the town after a comma.';
  // street names straight from the road data; "Main St, Conroe" looks around Conroe
  const mine = async () => {
    const [st, town] = q.split(','), tk = town && n(town.trim()), t = tk && places.find(p => n(p[0]) === tk), at = t ? { lat: t[3], lon: t[2] } : c;
    const { list: l } = await ask('streets', { q: st, ...at }); if (my !== seq) return []; return l.map(p => ({ name: p.name, sub: `Street, ${t ? t[0] : (p.d / 1609).toFixed(1) + ' mi away'}`, lat: p.lat, lon: p.lon }));
  };
  list([...base, ...loc], q.length < 4 ? 'Keep typing' : 'Searching');
  if (demo || !navigator.onLine) { if (q.length > 3) { const l = await mine(); if (my === seq) list([...base, ...loc, ...l], none); } return; }
  if (q.length < 3) return;
  try {
    const b = man.bounds, r = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&lat=${c.lat.toFixed(2)}&lon=${c.lon.toFixed(2)}&limit=8&lang=en&bbox=${b.join(',')}`, { signal: AbortSignal.timeout(5000) }), j = await r.json(); if (my !== seq) return;
    const net = j.features.map(f => { const a = f.properties, st = [a.housenumber, a.street].filter(Boolean).join(' '), name = a.name || st || a.city; return { name, sub: [a.name && st, a.city || a.county, a.state !== man.region ? a.state : ''].filter(x => x && x !== name).join(', '), lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0] }; });
    const seen = new Set(loc.map(p => p.name + p.lat.toFixed(1)));
    list([...base, ...loc.slice(0, 3), ...net.filter(p => { const s = p.name + p.lat.toFixed(1); if (seen.has(s)) return false; seen.add(s); return true; })], 'Nothing found');
  } catch { const l = q.length > 3 ? await mine() : []; if (my === seq) list([...base, ...loc, ...l, { name: `Search for “${q}”`, sub: 'Look up the exact address', find: q }]); }
}
function dropPin(ll) {
  if (Date.now() - (S.pinAt || 0) < 1000) return; S.pinAt = Date.now(); S.pinLifted = S.touching ? 0 : Date.now();      // some phones report one long press twice
  if (navigator.vibrate) navigator.vibrate(20); const p = { name: `Pin at ${ll.lat.toFixed(4)}, ${ll.lng.toFixed(4)}`, lat: ll.lat, lon: ll.lng }, el = $('pin'), m = new maplibregl.Marker({ element: marker('pin') }).setLngLat(ll).addTo(map);
  el.innerHTML = '<b>Use this spot?</b><button class="plain" id="p-from">Start here</button><button class="primary" style="height:50px" id="p-to">Go here</button>'; el.hidden = false;
  const named = ask('where', { lat: p.lat, lon: p.lon }).then(w => { if (w.name) { p.name = 'Near ' + w.name; p.sub = 'Pinned spot'; el.querySelector('b').textContent = p.name; } }).catch(() => {});
  const done = async f => { m.remove(); el.hidden = true; if (f) { await Promise.race([named, new Promise(r => setTimeout(r, 900))]); field = f; choose(p); } }; $('p-from').onclick = () => done('from'); $('p-to').onclick = () => done('to'); if (S.pinOff) S.pinOff();
  const tap = () => { if (S.pinLifted && Date.now() - S.pinLifted > 500) done(); }; map.on('click', tap); S.pinOff = () => { map.off('click', tap); m.remove(); };
}

/* -------------------------------------------------------------- form */
function labels() {
  const loop = S.mode === 'loop', L = loop ? LOOPS : EXTRA, i = loop ? S.loop : S.extra, m = L[i];
  $('m-go').setAttribute('aria-selected', !loop); $('m-loop').setAttribute('aria-selected', loop);
  $('to-label').textContent = loop ? (S.route ? 'Loop from ' + (S.from ? S.from.name : 'here') : 'Loop ride') : S.to ? S.to.name : 'Where to?'; $('from-label').textContent = S.from ? S.from.name : 'My location';
  $('extra-label').textContent = loop ? 'Ride length' : 'Extra time'; $('extra').value = i; $('extra').max = L.length - 1;
  $('extra-out').textContent = loop ? LW.dur(m * 60) : m ? '+' + LW.dur(m * 60) : 'None';
  $('end-a').textContent = loop ? 'Quick spin' : 'Straight there'; $('end-b').textContent = loop ? 'All day' : 'Way out of the way'; $('toward').hidden = !loop;
  $('toward').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.d === S.toward)); chips(); sheetSize();
}
function form() {
  $('m-go').onclick = () => { S.mode = 'go'; stale(); labels(); ends(); }; $('m-loop').onclick = () => { S.mode = 'loop'; stale(); labels(); ends(); };
  $('clear').onclick = () => { S.to = S.from = null; stale(); labels(); ends(); if (!demo) settle(); };
  $('open-to').onclick = () => S.mode === 'loop' ? openSearch('from') : openSearch('to'); $('open-from').onclick = () => openSearch('from');
  $('extra').oninput = e => { S[S.mode === 'loop' ? 'loop' : 'extra'] = +e.target.value; labels(); };
  $('extra').onchange = () => { store.set('extra', S.extra); store.set('loop', S.loop); if (S.route) { if (S.busy) S.replan = true; else { $('plan').hidden = false; hideGo(); plan(); } } };
  $('toward').querySelectorAll('button').forEach(b => { b.onclick = () => { S.toward = b.dataset.d; stale(); labels(); }; });
  $('q').oninput = e => { clearTimeout(timer); timer = setTimeout(() => hits(e.target.value), 220); };
  $('q').onkeydown = e => { const v = e.target.value.trim(); if (e.key === 'Enter' && v.length > 2 && !demo && navigator.onLine) { clearTimeout(timer); seq++; e.target.blur(); lookup(v); } };
  document.querySelectorAll('.back').forEach(b => { b.onclick = () => { b.closest('.page').hidden = true; if (b.closest('#settings')) closeSet(); }; });
  $('fab-loc').onclick = async () => { if (S.nav) { S.free = false; document.body.classList.remove('free'); return; } const m = await locate(); if (m) map.easeTo({ center: [m.lon, m.lat], zoom: Math.max(12, map.getZoom()), duration: 500 }); };
  $('fab-fun').onclick = () => { S.fun = !S.fun; store.set('fun', S.fun); $('fab-fun').setAttribute('aria-pressed', S.fun); map.setLayoutProperty('fun', 'visibility', S.fun ? 'visible' : 'none'); };
  $('fab-fun').setAttribute('aria-pressed', S.fun); $('open-set').onclick = openSet;
  $('d-end').onclick = end; $('d-direct').onclick = direct; $('d-mute').onclick = () => { S.set.voice = !S.set.voice; store.set('set', S.set); if (!S.set.voice && 'speechSynthesis' in self) speechSynthesis.cancel(); menu(); };
  $('t-up').onclick = () => thumb(1); $('t-dn').onclick = () => thumb(-1); $('plan').onclick = () => plan(); addEventListener('resize', sheetSize);
}
let toastT = 0;
function toast(t, btn, fn, ms = 5000) { const el = $('toast'); el.innerHTML = `<span>${esc(t)}</span>${btn ? `<button>${esc(btn)}</button>` : ''}`; el.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { el.hidden = true; }, ms); if (btn) el.querySelector('button').onclick = () => { el.hidden = true; fn(); }; }

/* ------------------------------------------------------- Android Auto, by way of OsmAnd */
function sendToCar() {
  const r = S.route; if (!r) return; const t = new Date(), title = r.loop ? 'Long Way loop' : 'Long Way to ' + r.name, two = n => String(n).padStart(2, '0');
  const file = `${title.normalize('NFD').replace(/[^A-Za-z0-9 -]/g, '').slice(0, 46).trim()} ${two(t.getHours())}${two(t.getMinutes())}.gpx`, a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([LW.gpx(r, title)], { type: 'application/gpx+xml' })); a.download = file; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  T.savePlan(r, r.loop ? 'Loop ride' : 'To ' + r.name); store.set('carSet', true); $('car').hidden = true; toast('Open the download in OsmAnd, then Follow track', 'Help', carPage, 12000);
}
function carPage() {
  $('car-body').innerHTML = `<p>OsmAnd is a free map app that works with Android Auto. Long Way hands it your exact route, with the turns and road names.</p>
  <h2>Set up once</h2><ol><li>Install <a href="https://play.google.com/store/apps/details?id=net.osmand" target="_blank" rel="noopener">OsmAnd from the Play Store</a>. Copies from anywhere else don’t show up in the car.</li><li>Open it, allow location, and download its Texas map. Do that on Wi-Fi, since it’s a big file.</li></ol>
  <h2>Each trip, while parked</h2><ol><li>Tap the button below. Chrome downloads a small route file.</li><li>Open that download and pick OsmAnd.</li><li>In OsmAnd, tap <b>Follow track</b>, then <b>Start</b>.</li><li>Plug in or connect to the car and choose OsmAnd on its screen.</li></ol>
  <button class="primary" id="car-go">${S.route ? 'Send this route' : 'Plan a route first'}</button><p style="margin-top:14px">Once it’s in OsmAnd, that app does the talking and rerouting. Your fun settings, thumbs and live traffic stay here. The route is also kept under Trips, so you can rate the roads after the drive.</p>`;
  $('car').hidden = false; $('car-go').onclick = () => S.route ? sendToCar() : ($('car').hidden = true);
}

/* ---------------------------------------------------------- settings */
let changed = false;
const mb = n => n > 9.95e8 ? (n / 1e9).toFixed(1) + ' GB' : Math.round(n / 1e6) + ' MB';
function openSet() {
  changed = false; const s = S.set, w = s.weights, a = s.avoid, L = S.learned, sw = (k, t, sub, on) => `<label class="row"><span>${t}${sub ? `<small>${sub}</small>` : ''}</span><input type="checkbox" class="sw" data-k="${k}" ${on ? 'checked' : ''}></label>`;
  const dial = (k, t) => `<label class="row"><span>${t}</span><input type="range" min="0" max="2" step=".25" value="${w[k]}" data-w="${k}"></label>`;
  let taste = ''; if (L && L.n) { const top = Object.entries(L.w).filter(([, v]) => Math.abs(v - 1) > .05).sort((x, y) => Math.abs(y[1] - 1) - Math.abs(x[1] - 1)).slice(0, 2).map(([k, v]) => `${v > 1 ? 'more' : 'less'} weight on ${k}`); taste = `<p>From ${L.n} rated ${L.n === 1 ? 'road' : 'roads'}: ${top.join(' and ') || 'no clear lean yet'}. <button id="s-forget" style="color:var(--red);font-weight:600">Clear ratings</button></p>`; }
  $('set-body').innerHTML = `<h2>What makes a road fun</h2><p>Slide right for more of it, all the way left to ignore it.</p>${dial('curves', 'Curves')}${dial('hills', 'Hills')}${dial('quiet', 'Low traffic')}${dial('scenery', 'Woods, water, parks')}${taste}
  <h2>Avoid</h2>${sw('gravel', 'Gravel and dirt', '', a.gravel)}${sw('tolls', 'Toll roads', '', a.tolls)}${sw('freeways', 'Freeways', 'Even when they’re the quick way between good parts', a.freeways)}${sw('streets', 'Neighborhood streets', '', a.streets)}
  <h2>Driving</h2>${sw('voice', 'Spoken directions', '', s.voice)}${sw('signs', 'Stop signs and lights ahead', 'From OpenStreetMap, which is missing some. A yellow STOP? means a bigger road is coming and there’s probably a sign', s.signs)}${sw('bends', 'Sharp-curve signs', 'Judged from the map, so they can miss one', s.bends)}${sw('trips', 'Save my drives', 'Kept on this phone for recaps', s.trips)}<div class="row"><span>Map colors</span><div class="pick" id="s-look">${['auto', 'day', 'night'].map(x => `<button data-v="${x}" class="${s.look === x ? 'on' : ''}">${x[0].toUpperCase() + x.slice(1)}</button>`).join('')}</div></div>${sw('hills', 'Hills and peaks on the map', '', s.hills)}
  ${demo ? '' : `<h2>Without a signal</h2><p id="s-off"></p><div class="meter" id="s-meter" hidden><i></i></div><button class="plain" id="s-dl"></button>
  <h2>Live traffic</h2><p>Paste a TomTom developer key to route around jams and closures. Without one, trips use average traffic counts and typical rush hours.</p><input type="text" id="s-key" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="TomTom key" value="${esc(s.key)}">`}
  <h2>About the data</h2><p>${esc(man.region)}: ${Math.round(man.roadKm / 1.609).toLocaleString()} miles of road, processed ${man.build.slice(4, 6)}/${man.build.slice(6, 8)}/${man.build.slice(0, 4)}. Roads © OpenStreetMap contributors.${man.counts ? ' Traffic counts from TxDOT.' : ''}${man.terrain ? ' Terrain from AWS Terrain Tiles.' : ''} Address search by Photon and Nominatim.</p>${demo ? '' : `<h2>App version</h2><p>${esc(VERSION)}. Updates install on their own, never in the middle of a trip.</p><button class="plain" id="s-up">Check for updates</button>`}`;
  const B = $('set-body'); B.querySelectorAll('[data-k]').forEach(i => { i.onchange = () => { const k = i.dataset.k; if (k in a) { a[k] = i.checked; changed = true; } else s[k] = i.checked; if (k === 'hills') { LW.hills = s.hills; for (const l of ['shade', 'l-peak']) if (map.getLayer(l)) map.setLayoutProperty(l, 'visibility', s.hills ? 'visible' : 'none'); } store.set('set', s); }; });
  B.querySelectorAll('[data-w]').forEach(i => { i.onchange = () => { w[i.dataset.w] = +i.value; changed = true; store.set('set', s); }; });
  B.querySelectorAll('#s-look button').forEach(b => { b.onclick = () => { s.look = b.dataset.v; store.set('set', s); B.querySelectorAll('#s-look button').forEach(x => x.classList.toggle('on', x === b)); look(); }; });
  if ($('s-forget')) $('s-forget').onclick = () => { S.ratings = []; store.set('ratings', []); S.learned = null; pushPrefs(); changed = true; openSet(); };
  if (!demo) { $('s-up').onclick = () => checkUpdates(true); $('s-key').onchange = e => { s.key = e.target.value.trim(); store.set('set', s); }; offlineUI(); } $('settings').hidden = false;
}
function closeSet() { pushPrefs(); if (changed && S.route) { if (S.busy) S.replan = true; else plan(); } }

/* ------------------------------------------------------ saving for offline */
const allFiles = m => { const o = ['data/places.json']; for (const k in m.g1) o.push(`data/g1/${k}.bin`); for (const k in m.g2) o.push(`data/g2/${k}.bin`); for (const z in m.map) for (const x in m.map[z]) for (const y of m.map[z][x]) o.push(`data/map/${z}/${x}/${y}.pbf`); for (const z in m.shade || {}) for (const x in m.shade[z]) for (const y of m.shade[z][x]) o.push(`data/shade/${z}/${x}/${y}.png`); return o; };
async function fetchAll(list, onp, ctl, name, v = man.build) {
  const c = name ? await caches.open(name) : await dataCache(); if (!c) throw new Error('nocache'); const have = new Set((await c.keys()).map(r => new URL(r.url).pathname)), base = new URL('./', location.href).pathname, q = list.filter(f => !have.has(base + f)), n = list.length; let done = n - q.length, bad = 0; onp(done / n);
  await Promise.all(Array.from({ length: 14 }, async () => { while (q.length && !ctl.stop) { const f = q.pop(); try { const r = await fetch(f + '?v=' + v, { cache: 'no-cache' }); if (r.ok) await c.put(f, r); else if (r.status !== 404) bad++; } catch { bad++; if (bad > 40) ctl.stop = true; } done++; if (done % 20 === 0) onp(done / n); } }));
  onp(done / n); return bad;
}
const bytesOf = m => m.bytes.graph + m.bytes.map + (m.bytes.shade || 0);
function offlineUI() {
  const t = $('s-off'), b = $('s-dl'), M = $('s-meter'), size = bytesOf(man), dl = S.dl;
  if (dl) { M.hidden = false; M.firstChild.style.width = dl.p * 100 + '%'; t.textContent = `${dl.fresh ? 'Getting newer roads' : 'Saving ' + man.region}: ${Math.round(dl.p * 100)}%. Keep the app open.`; b.textContent = 'Pause'; b.onclick = () => { dl.stop = true; }; return; }
  M.hidden = true;
  if (S.newData && store.get('saved', false)) { t.textContent = `Newer road data is out (${mb(bytesOf(S.newData))}). It downloads by itself on Wi-Fi, or you can get it now.`; b.textContent = 'Update saved roads'; b.onclick = stageRoads; return; }
  if (store.get('saved', false)) { t.textContent = `All of ${man.region} is saved on this phone. Maps, planning and rerouting work with no signal.`; b.textContent = 'Check for gaps'; b.onclick = download; return; }
  t.textContent = `Starting a trip saves the area around it. To plan anywhere with no signal, save the whole state (${mb(size)}).`; b.textContent = `Save all of ${man.region}`; b.onclick = download;
}
async function download() {
  const ctl = S.dl = { p: 0, stop: false }, ui = () => { if (!$('settings').hidden && $('s-off')) offlineUI(); }; ui(); awake(); if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  try { const bad = await fetchAll(allFiles(man), p => { ctl.p = p; ui(); }, ctl); S.dl = null; if (ctl.stop) toast('Paused. It picks up where it left off.'); else if (bad) toast(`${bad} pieces didn’t download. Tap again to fill them in.`); else { store.set('saved', true); toast(`All of ${man.region} is saved`); } } catch { S.dl = null; toast('This browser won’t let the app save files'); } ui(); settle();
}
async function saveAround(r) {                 // the map and side streets within a couple of miles of the trip
  if (!navigator.onLine || store.get('saved', false)) return; const want = new Set(['data/places.json']), T = (lon, lat, z) => { const n = 2 ** z, s = Math.sin(lat * Math.PI / 180); return [Math.floor((lon + 180) / 360 * n), Math.floor((.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n)]; };
  let nx = 0; for (let i = 0; i < r.cum.length; i++) { if (r.cum[i] < nx) continue; nx = r.cum[i] + 1500; const lon = r.xy[2 * i], lat = r.xy[2 * i + 1];
    for (const [dx, dy] of [[0, 0], [.03, 0], [-.03, 0], [0, .03], [0, -.03]]) { for (let z = 5; z <= 12; z++) { const [x, y] = T(lon + dx, lat + dy, z); if (man.map[z] && man.map[z][x] && man.map[z][x].includes(y)) want.add(`data/map/${z}/${x}/${y}.pbf`); if (man.shade && man.shade[z] && man.shade[z][x] && man.shade[z][x].includes(y)) want.add(`data/shade/${z}/${x}/${y}.png`); } const [x, y] = T(lon + dx, lat + dy, 11); if (man.g2[x + '/' + y]) want.add(`data/g2/${x}/${y}.bin`); } }
  try { await fetchAll([...want], () => {}, { stop: false }); } catch { /* the trip still works from memory */ }
}

/* ------------------------------------------------------------- start up */
async function boot() {
  watchApp();
  try { const k = JSON.parse(sessionStorage.getItem('lw.form')); sessionStorage.removeItem('lw.form'); if (k) Object.assign(S, k); } catch { /* nothing kept */ }
  form(); labels();
  try { man = await getManifest(); } catch { $('go-row').innerHTML = '<p class="note warn">The road data hasn’t been built yet, or there’s no signal. Once the build on GitHub finishes, reload this page.</p>'; sheetSize(); return; }
  initMap(); await startWorker(); T.wire(); buttons(); ends();
  const was = store.get('ver', ''); if (!demo && was !== VERSION) { if (was || store.get('view', null)) toast('Updated. ' + NEWS, '', null, 7000); store.set('ver', VERSION); }
  if (demo) { demo.setup(S, { labels, ends, plan, place }); return; }
  const p = navigator.permissions && await navigator.permissions.query({ name: 'geolocation' }).catch(() => null);
  if (!p || p.state === 'granted') locate(true).then(m => { if (m && !S.route && !S.nav && !store.get('view', null)) map.jumpTo({ center: [m.lon, m.lat], zoom: 11 }); });
  const t = store.get('trip', null);
  if (!t || Date.now() - t.t >= 12 * 3600e3) T.tidy(); else {
    const el = $('resume'); el.innerHTML = `<span>${t.loop ? 'Pick your loop back up?' : `Still headed to ${esc(t.name)}?`}</span><button class="plain" id="r-no">No</button><button class="plain" id="r-yes" style="background:var(--green);color:#fff">Resume</button>`; el.hidden = false; sheetSize();
    $('r-no').onclick = () => { store.del('trip'); el.hidden = true; sheetSize(); T.tidy(); };
    $('r-yes').onclick = async () => { el.hidden = true; try { const { route: r } = await ask('restore', { save: t.save }); Object.assign(r, { name: t.name, loop: t.loop, to: t.to, from: t.from, budget: t.budget }); S.route = r; start(false, r); const m = await locate(); if (m && S.nav) { const q = S.nav.match(m.lat, m.lon, 0, r.meters, m.heading); if (q && q.d < 80) S.nav.pos = q.at; } } catch { toast('Couldn’t bring that trip back. Plan it again.'); store.del('trip'); } };
  }
}
self.LWapp = Object.assign(S, { T, fix: onFix }); boot();
})();
