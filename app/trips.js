/* Long Way: saves your drives on this phone and lets you look back on them.
   A recap lays the drive back onto the roads, so you can pick any part of it and rate it with your gloves off. */
/* global maplibregl, LW */
(() => {
'use strict';
const $ = id => document.getElementById(id), esc = LW.esc, MI = 1609.344, FT = 3.28084, MPH = 2.23694;
const big = n => Math.round(n).toLocaleString('en-US'), miles = m => (m / MI).toFixed(m < 9.95 * MI ? 1 : 0);

LW.Trips = function (C) {
  const { S, ask, toast } = C;
  /* ----------------------------------------------------------- storage */
  let dbp = null;
  const db = () => dbp || (dbp = new Promise((ok, no) => { const q = indexedDB.open('longway', 1); q.onupgradeneeded = () => { q.result.createObjectStore('trips', { keyPath: 'id' }); q.result.createObjectStore('tracks', { keyPath: 'id' }); }; q.onsuccess = () => ok(q.result); q.onerror = () => { dbp = null; no(q.error); }; }));
  const run = async (names, mode, fn) => { const d = await db(); return new Promise((ok, no) => { const t = d.transaction(names, mode); let out; const q = fn(...names.map(n => t.objectStore(n))); if (q) q.onsuccess = () => { out = q.result; }; t.oncomplete = () => ok(out); t.onerror = t.onabort = () => no(t.error); }); };
  const list = async () => (await run(['trips'], 'readonly', s => s.getAll())).sort((a, b) => b.start - a.start);
  const put = (meta, track) => run(['trips', 'tracks'], 'readwrite', (a, b) => { a.put(meta); if (track) b.put({ id: meta.id, ...track }); });
  const drop = id => run(['trips', 'tracks'], 'readwrite', (a, b) => { a.delete(id); b.delete(id); });
  const track = id => run(['tracks'], 'readonly', s => s.get(id));

  /* --------------------------------------------------------- recording */
  let rec = null, timer = 0;
  const pack = r => ({ x: Int32Array.from(r.x), y: Int32Array.from(r.y), t: Uint32Array.from(r.t), v: Uint16Array.from(r.v) });
  const meta = (r, done) => ({ id: r.id, name: r.name, kind: r.kind || 'drive', start: r.start, seconds: r.t.length ? r.t[r.t.length - 1] / 10 : r.seconds || 0, meters: r.m, path: sketch(r.x, r.y), done });
  function sketch(x, y) {                                // little drawing of the trip for the list
    const n = x.length; if (n < 2) return ''; const k = Math.cos(y[0] / 1e6 * Math.PI / 180); let a = 1e12, b = -1e12, c = 1e12, d = -1e12; for (let i = 0; i < n; i++) { a = Math.min(a, x[i]); b = Math.max(b, x[i]); c = Math.min(c, y[i]); d = Math.max(d, y[i]); }
    const s = 44 / Math.max((b - a) * k, d - c, 1), ox = 28 - (a + b) / 2 * k * s, oy = 28 + (c + d) / 2 * s; let o = '', px = -9, py = -9; const step = Math.max(1, Math.floor(n / 400));
    for (let i = 0; i < n; i += step) { const X = x[i] * k * s + ox, Y = oy - y[i] * s; if (Math.hypot(X - px, Y - py) < 1.2 && i + step < n) continue; o += (o ? 'L' : 'M') + X.toFixed(1) + ' ' + Y.toFixed(1); px = X; py = Y; } return o;
  }
  const flush = done => { if (!rec || !rec.x.length) return Promise.resolve(); return put(meta(rec, done), pack(rec)).catch(() => {}); };
  async function begin(r) {
    if (rec || S.set.trips === false) return; const id = Date.now(); rec = { id, start: id, name: r.loop ? 'Loop ride' : 'To ' + (r.name || 'somewhere'), x: [], y: [], t: [], v: [], m: 0 };
    clearInterval(timer); timer = setInterval(() => flush(false), 25000);
    // the app closed in the middle of a trip and has just picked it back up: carry on with the same record
    try { const old = (await list()).find(t => !t.done && t.name === rec.name && id - t.start - t.seconds * 1000 < 3 * 3600e3); if (old && rec && rec.id === id) { const k = await track(old.id), add = Math.round((rec.start - old.start) / 100); rec.x = [...k.x, ...rec.x]; rec.y = [...k.y, ...rec.y]; rec.t = [...k.t, ...rec.t.map(t => t + add)]; rec.v = [...k.v, ...rec.v]; rec.m += old.meters; rec.id = old.id; rec.start = old.start; } } catch { /* start fresh */ }
  }
  function add(f) {
    if (!rec || f.acc > 65) return; const n = rec.x.length, x = Math.round(f.lon * 1e6), y = Math.round(f.lat * 1e6), t = Math.round((f.t - rec.start) / 100); let d = 0;
    if (n) { d = LW.hav(rec.y[n - 1] / 1e6, rec.x[n - 1] / 1e6, f.lat, f.lon); const gap = t - rec.t[n - 1]; if (gap <= 0 || (d < 8 && gap < 150)) return; if (d < Math.max(6, f.acc * .6) && f.speed < 1) d = 0; }
    rec.x.push(x); rec.y.push(y); rec.t.push(Math.max(0, t)); rec.v.push(Math.min(65535, Math.max(0, Math.round((f.speed || 0) * 100)))); rec.m += d;
  }
  async function finish() {
    clearInterval(timer); const r = rec; rec = null; if (!r) return null;
    try { if (r.m < 800) { await drop(r.id); return null; } const m = meta(r, true); await put(m, pack(r)); if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); return m; } catch { return null; }
  }
  async function tidy() { try { for (const t of await list()) if (!t.done && !(rec && rec.id === t.id)) { if (t.meters < 800) await drop(t.id); else { t.done = true; await put(t); } } } catch { /* no storage here */ } }
  // a planned line as a track, so a trip driven through another app can be rated here too
  async function savePlan(r, title) {
    const x = [], y = []; for (let i = 0; i < r.cum.length - 1; i++) { const L = r.cum[i + 1] - r.cum[i], n = Math.max(1, Math.round(L / 25)); for (let k = 0; k < n; k++) { x.push(Math.round((r.xy[2 * i] + (r.xy[2 * i + 2] - r.xy[2 * i]) * k / n) * 1e6)); y.push(Math.round((r.xy[2 * i + 1] + (r.xy[2 * i + 3] - r.xy[2 * i + 1]) * k / n) * 1e6)); } }
    const m = { id: Date.now(), name: title, kind: 'plan', start: Date.now(), seconds: r.seconds, meters: r.meters, path: sketch(x, y), done: true };
    try { for (const t of await list()) if (t.kind === 'plan' && t.name === title && Math.abs(t.meters - r.meters) < 30 && m.start - t.start < 6 * 3600e3) await drop(t.id); await put(m, { x: Int32Array.from(x), y: Int32Array.from(y), t: new Uint32Array(0), v: new Uint16Array(0) }); } catch { /* the file still went out */ }
  }
  async function addFile(f) {
    const doc = new DOMParser().parseFromString(await f.text(), 'text/xml'), p = [...doc.getElementsByTagNameNS('*', 'trkpt')], pts = p.length > 1 ? p : [...doc.getElementsByTagNameNS('*', 'rtept')];
    if (pts.length < 2) return toast('That file has no track in it');
    const time = q => { const t = q.getElementsByTagNameNS('*', 'time')[0]; return t ? Date.parse(t.textContent) : NaN; }, t0 = time(pts[0]), timed = Number.isFinite(t0) && time(pts[pts.length - 1]) > t0; const r = { id: Date.now(), kind: 'file', start: timed ? t0 : Date.now(), x: [], y: [], t: [], v: [], m: 0 };
    for (const q of pts) { const la = +q.getAttribute('lat'), lo = +q.getAttribute('lon'), n = r.x.length; if (!Number.isFinite(la) || !Number.isFinite(lo)) continue; const T1 = timed ? Math.max(0, Math.round((time(q) - t0) / 100)) : 0, x0 = r.x[n - 1], y0 = r.y[n - 1], T0 = r.t[n - 1], d = n ? LW.hav(y0 / 1e6, x0 / 1e6, la, lo) : 0; r.m += d;
      // route files only have a point where the road bends, so fill in the straights
      const k = n && d > 40 && d < 40000 ? Math.ceil(d / 25) : 1; for (let i = 1; i <= k; i++) { const f = i / k; r.x.push(Math.round(n ? x0 + (lo * 1e6 - x0) * f : lo * 1e6)); r.y.push(Math.round(n ? y0 + (la * 1e6 - y0) * f : la * 1e6)); if (timed) { r.t.push(Math.round(n ? T0 + (T1 - T0) * f : T1)); r.v.push(0); } } }
    const nm = doc.querySelector('metadata > name, trk > name'); r.name = (nm && nm.textContent.trim()) || f.name.replace(/\.gpx$/i, ''); const m = meta(r, true); try { await put(m, pack(r)); } catch { return toast('This browser won’t let the app save trips'); } open(m.id, 'list');
  }

  /* -------------------------------------------------------------- list */
  const when = t => new Date(t).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  async function show() {
    const el = $('trip-list'); $('trips').hidden = false; let l = []; try { l = (await list()).filter(t => t.done); } catch { /* private window */ }
    el.innerHTML = l.map(t => `<li><button class="trip" data-id="${t.id}"><svg viewBox="0 0 56 56"><path d="${t.path}"/></svg><span><b>${esc(t.name)}</b><small>${t.kind === 'plan' ? 'Sent to car ' : ''}${when(t.start)}</small><small>${miles(t.meters)} mi${t.seconds ? ', ' + LW.dur(t.seconds) : ''}</small></span></button><button class="x" data-x="${t.id}" aria-label="Delete ${esc(t.name)}"><svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7 7 17"/></svg></button></li>`).join('')
      + `<li class="none">${l.length ? '' : 'Drives you navigate here show up in this list when they end. Routes you send to the car do too.<br><br>'}${S.set.trips === false ? 'Saving is turned off in Settings. ' : ''}Trips stay on this phone. Nothing is uploaded.</li><li class="add"><label class="plain">Add a GPX track from another app<input type="file" accept=".gpx,application/gpx+xml,application/octet-stream,text/xml" hidden></label></li>`;
    el.querySelectorAll('.trip').forEach(b => { b.onclick = () => open(+b.dataset.id, 'list'); });
    el.querySelectorAll('.x').forEach(b => { b.onclick = async () => { const id = +b.dataset.x, m = l.find(t => t.id === id), k = await track(id); await drop(id); show(); toast('Trip deleted', 'Undo', async () => { await put(m, k); show(); }); }; });
    el.querySelector('input').onchange = e => { if (e.target.files[0]) addFile(e.target.files[0]).catch(() => toast('Couldn’t read that file')); };
  }

  /* ------------------------------------------------------------- recap */
  let R = null, marks = [];
  async function open(id, from) {
    const m = (await list()).find(t => t.id === id), k = m && await track(id); if (!k) return toast('That trip is gone');
    $('trips').hidden = true; S.recap = true; document.body.classList.add('recap'); R = { m, k, from, tab: 'ele' };
    $('rc-name').innerHTML = `<b>${esc(m.name)}</b><small>${m.kind === 'plan' ? 'Planned route, sent to car ' : ''}${when(m.start)}</small>`; $('recap').classList.add('wait'); $('rc-stats').innerHTML = ''; $('rc-road').textContent = 'Matching your trip to the roads'; C.sheetSize();
    const mine = R; let r;
    try { ({ r } = await ask('recap', { lon: Float64Array.from(k.x, v => v / 1e6), lat: Float64Array.from(k.y, v => v / 1e6) })); }
    catch (e) { console.error(e.message, e.detail || ''); if (R === mine) { close(); toast(e.message === 'offline' ? 'No signal, and the roads for this trip aren’t saved' : 'Couldn’t match this trip to any roads'); } return; }
    if (R !== mine) return; Object.assign(R, r); $('recap').classList.remove('wait');
    work(); draw(); stats(); chart(); C.sheetSize(); fit(0, R.D.length - 1);
    // start on the best stretch, since that's the one most worth a thumb
    let b = 0; R.secs.forEach((s, i) => { const v = q => (score(q) - .1) * Math.min(q.b - q.a, 16000); if (v(s) > v(R.secs[b])) b = i; }); pick(R.secs[b].i, R.secs[b].j);
  }
  function work() {
    const { D, at, k, parts, Z } = R, n = D.length, t = R.T = new Float64Array(n), v = R.V = new Float64Array(n), timed = R.timed = k.t.length === k.x.length && k.t.length > 1;
    let drive = 0, stop = 0, top = 0;
    if (timed) {
      const own = k.v.some(x => x > 0);
      for (let i = 0; i < n; i++) t[i] = k.t[at[i]] / 10;
      for (let i = 1; i < n; i++) { const dt = Math.max(.1, t[i] - t[i - 1]), d = D[i] - D[i - 1]; let q = d / dt; if (own && dt < 12) { let a = 0, c = 0; for (let j = at[i - 1] + 1; j <= at[i]; j++) { a += k.v[j]; c++; } if (c) q = a / c / 100; } v[i] = Math.min(70, q); if (d / dt < 1.2 && dt > 4) stop += dt; else drive += dt; }
      v[0] = v[1]; const s = v.slice(); for (let i = 1; i < n - 1; i++) v[i] = Math.max(Math.min(s[i - 1], s[i]), Math.min(Math.max(s[i - 1], s[i]), s[i + 1])); top = Math.max(...v);
    }
    let hi = 0, lo = 0; for (let i = 0; i < n; i++) { if (Z[i] > Z[hi]) hi = i; if (Z[i] < Z[lo]) lo = i; } const up = LW.climb(Z);
    const once = new Set(); let good = 0; for (const p of parts) if (p.f >= .4 && !once.has(p.keys[0])) { once.add(p.keys[0]); good += p.b - p.a; }
    Object.assign(R, { drive, stop, top, up, hi: Z[hi], lo: Z[lo], good, L: D[n - 1] });
    // one entry per road, with driveways and crossings folded into their neighbors
    const s = []; parts.forEach((p, i) => { const q = s[s.length - 1]; if (q && (q.name === p.name || !p.name)) { q.b = p.b; q.j = i; } else s.push({ name: p.name, long: p.long, a: p.a, b: p.b, i, j: i }); });
    for (let i = 0; i < s.length; i++) { const q = s[i]; if (q.b - q.a > 320 || s.length < 2) continue; const w = i ? s[i - 1] : s[i + 1]; if (i) { w.b = q.b; w.j = q.j; } else { w.a = q.a; w.i = q.i; } s.splice(i, 1); const z = s[i - 1], y = s[i]; if (z && y && z.name === y.name) { z.b = y.b; z.j = y.j; s.splice(i, 1); } i = Math.max(-1, i - 2); }
    R.secs = s;
  }
  const span = q => R.parts.slice(q.i, q.j + 1), score = q => { let a = 0, L = 0; for (const p of span(q)) { a += p.f * (p.b - p.a); L += p.b - p.a; } return L ? a / L : 0; };
  const ix = m => { const D = R.D; let a = 0, b = D.length - 1; while (a < b) { const q = a + b >> 1; if (D[q] < m) a = q + 1; else b = q; } return a; };
  function stats() {
    const c = (v, u, l) => `<div><b>${v}<small>${u}</small></b><span>${l}</span></div>`, hill = R.hi - R.lo > 1 || R.hi > 0;
    $('rc-stats').innerHTML = `<div class="grid">${c(miles(R.L), 'mi', 'Distance')}${R.timed ? c(LW.dur(R.drive).replace(/ h/, '<small>h</small>').replace(/ min/, '<small>m</small>'), '', 'Driving') + c(Math.round(R.L / Math.max(1, R.drive) * MPH), 'mph', 'Average') : c(miles(R.good), 'mi', 'Good road') + c(R.curves, '', 'Sharp curves')}${hill ? c(big(R.up * FT), 'ft', 'Climbing') + c(big(R.hi * FT), 'ft', 'High point') : ''}${R.timed ? c(miles(R.good), 'mi', 'Good road') : hill ? c(big(R.lo * FT), 'ft', 'Low point') : ''}</div>`
      + (R.timed ? `<p>${[`Top speed ${Math.round(R.top * MPH)} mph`, R.curves ? `${R.curves} sharp curve${R.curves > 1 ? 's' : ''}` : '', R.stop > 90 ? `stopped for ${LW.dur(R.stop)}` : ''].filter(Boolean).join(', ')}.${R.partial ? ' Some roads weren’t saved, so parts may be missing.' : ''}</p>` : '');
  }
  function draw() {
    C.drawRoute({ xy: R.xy, segs: R.parts.map(p => ({ a: p.i, b: p.j, f: p.f })) }); for (const m of marks) m.remove(); const n = R.D.length - 1, M = (i, c) => new maplibregl.Marker({ element: C.marker(c) }).setLngLat([R.xy[2 * i], R.xy[2 * i + 1]]).addTo(C.map()); marks = [M(0, 'pin a'), M(n, 'pin')];
  }
  function fit(i, j, max) {
    let w = 180, e = -180, s = 90, n = -90; for (let k = i; k <= j; k++) { const x = R.xy[2 * k], y = R.xy[2 * k + 1]; w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
    requestAnimationFrame(() => C.map().fitBounds([[w, s], [e, n]], { padding: C.wide() ? { left: 440, top: 30, right: 60, bottom: 30 } : { left: 34, right: 34, top: 84, bottom: Math.min($('recap').offsetHeight + 24, innerHeight * .7) }, duration: 600, maxZoom: max || 14.5, bearing: 0, pitch: 0 }));
  }
  function chart() {
    const { D, Z, V, parts, L } = R, W = 1000, H = 100, svg = $('rc-plot').firstElementChild, spd = R.tab === 'spd', X = m => (m / L * W).toFixed(1); let s = '';
    document.querySelector('[data-t=spd]').hidden = !R.timed; document.querySelectorAll('#rc-chart [data-t]').forEach(b => b.classList.toggle('on', b.dataset.t === R.tab));
    const lo = spd ? 0 : R.lo, hi = spd ? Math.max(20, R.top * 1.08) : Math.max(R.hi, R.lo + 30), Y = v => 8 + 80 * (1 - (v - lo) / (hi - lo)), val = spd ? V : Z, step = Math.max(1, Math.floor(D.length / 900));
    let i = 0; while (i < parts.length) { const c = LW.funColor(parts[i].f); let j = i; while (j + 1 < parts.length && LW.funColor(parts[j + 1].f) === c) j++; const a = parts[i].i, b = parts[j].j; let p = `M${X(D[a])} ${H}`; for (let k = a; k < b; k += step) p += `L${X(D[k])} ${Y(val[k]).toFixed(1)}`; s += `<path d="${p}L${X(D[b])} ${Y(val[b]).toFixed(1)}L${X(D[b])} ${H}z" fill="${c}" stroke="${c}" stroke-width=".6"/>`; i = j + 1; }
    if (spd) { let p = '', was = 0; for (const q of parts) { if (!q.posted) { was = 0; continue; } const y = Y(q.mph / MPH).toFixed(1); p += `${was ? 'L' : 'M'}${X(q.a)} ${y}L${X(q.b)} ${y}`; was = 1; } s += `<path d="${p}" fill="none" stroke="var(--ink)" stroke-width="2" stroke-dasharray="5 4" vector-effect="non-scaling-stroke"/>`; }
    for (const q of parts) if (q.v) s += `<rect x="${X(q.a)}" y="93" width="${(X(q.b) - X(q.a) + .6).toFixed(1)}" height="7" fill="${q.v > 0 ? 'var(--accent)' : 'var(--red)'}" stroke="none"/>`;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.innerHTML = s; $('rc-key').textContent = spd ? 'Dashes are the limit' : R.hi > 0 ? `${big(R.lo * FT)} to ${big(R.hi * FT)} ft` : '';
  }
  // choose parts i..j
  function pick(i, j, still) {
    R.sel = { i, j }; const P = R.parts, a = P[i].a, b = P[j].b, L = R.L, A = ix(a), B = Math.max(ix(b), A + 1), by = new Map(); let rated = 0, len = 0;
    for (const p of span(R.sel)) { const w = p.b - p.a; len += w; if (p.name) by.set(p.name, (by.get(p.name) || 0) + w); rated += p.v * w; }
    const names = [...by].sort((x, y) => y[1] - x[1]).filter((x, k) => !k || x[1] > 500), t = R.timed ? R.T[B] - R.T[A] : 0, up = LW.climb(R.Z.subarray(A, B + 1));
    let mv = 0; if (R.timed) for (let k = A + 1; k <= B; k++) { const dt = R.T[k] - R.T[k - 1]; if ((R.D[k] - R.D[k - 1]) / Math.max(.1, dt) >= 1.2 || dt <= 4) mv += dt; }
    const nm = names.length ? names[0][0] : 'Unnamed road', sc = Math.round(score(R.sel) * 100);
    $('rc-road').innerHTML = `<b>${/^[A-Z]{1,3}[- ]?\d/.test(nm) ? LW.shield(nm) : esc(nm)}${names.length > 1 ? `<i> + ${names.length - 1} more</i>` : ''}</b><span>${miles(b - a)} mi${t > 0 && mv > 0 ? `, avg ${Math.round((b - a) / mv * MPH)} mph` : ''}${up * FT > 60 ? `, ${big(up * FT)} ft up` : ''}</span><span>Fun score ${sc}</span>`;
    const on = len && Math.abs(rated) > len * .6 ? Math.sign(rated) : 0; $('rc-rate').querySelectorAll('button').forEach(q => { const me = +q.dataset.v === on; q.classList.toggle('on', me); q.setAttribute('aria-pressed', me); });
    $('rc-a').style.left = $('rc-out-a').style.width = a / L * 100 + '%'; $('rc-b').style.left = b / L * 100 + '%'; $('rc-out-b').style.width = (1 - b / L) * 100 + '%';
    if (still) return; const c = []; for (let k = A; k <= B; k++) c.push([R.xy[2 * k], R.xy[2 * k + 1]]); const g = { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: c } }; LW.sources.sel = g; const src = C.map().getSource('sel'); if (src) src.setData(g);
  }
  const partAt = m => { const P = R.parts; let a = 0, b = P.length - 1; while (a < b) { const q = a + b >> 1; if (P[q].b < m) a = q + 1; else b = q; } return a; };
  const secAt = m => R.secs.findIndex((s, i) => m <= s.b || i === R.secs.length - 1), pickSec = i => { const s = R.secs[i]; pick(s.i, s.j); };
  function rate(v) {
    if (!R || !R.sel) return; const P = span(R.sel).filter(p => p.keys.length), a = R.parts[R.sel.i].a, b = R.parts[R.sel.j].b; if (!P.length) return toast('No mapped road there to rate'); if (navigator.vibrate) navigator.vibrate(30);
    const off = $('rc-rate').querySelector(`[data-v="${v}"]`).classList.contains('on'), keys = [...new Set(P.flatMap(p => p.keys))], w = k => P.reduce((s, p) => s + p[k] * (p.b - p.a), 0) / P.reduce((s, p) => s + p.b - p.a, 0), was = P.map(p => p.v), nm = ($('rc-road').querySelector('b') || {}).textContent.trim();
    const undo = C.addRating({ v: off ? 0 : v, name: nm, keys, C: w('C'), H: w('H'), Q: w('Q'), S: w('S'), m: Math.round(b - a), t: Date.now() }); const s = { ...R.sel }, mine = R; P.forEach(p => { p.v = off ? 0 : v; }); chart(); pick(s.i, s.j);
    toast(off ? `${nm}: rating removed` : `${nm}, ${miles(b - a)} mi: ${v > 0 ? 'more' : 'less'} like this`, 'Undo', () => { undo(); P.forEach((p, i) => { p.v = was[i]; }); if (R === mine) { chart(); pick(s.i, s.j); } });
  }
  function close() {
    const from = R && R.from; R = null; S.recap = false; document.body.classList.remove('recap'); for (const m of marks) m.remove(); marks = []; const e = { type: 'FeatureCollection', features: [] }; LW.sources.sel = e; const s = C.map().getSource('sel'); if (s) s.setData(e);
    C.back(); if (from === 'list') show();
  }
  function wire() {
    $('fab-trips').onclick = show; $('rc-back').onclick = close; $('rc-prev').onclick = () => step(-1); $('rc-next').onclick = () => step(1); $('rc-rate').querySelectorAll('button').forEach(b => { b.onclick = () => rate(+b.dataset.v); });
    document.querySelectorAll('#rc-chart [data-t]').forEach(b => { b.onclick = () => { if (!R.parts) return; R.tab = b.dataset.t; chart(); }; });
    const step = d => { if (!R || !R.sel) return; const i = Math.max(0, Math.min(R.secs.length - 1, secAt((R.parts[R.sel.i].a + R.parts[R.sel.j].b) / 2) + d)), s = R.secs[i]; pickSec(i); fit(ix(s.a), ix(s.b)); };
    // tap the chart for a road, drag across it for any stretch, or pull either end
    const el = $('rc-plot'); let drag = null; const at = e => { const r = el.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * R.L; };
    el.addEventListener('pointerdown', e => { if (!R || !R.sel) return; e.preventDefault(); el.setPointerCapture(e.pointerId); const r = el.getBoundingClientRect(), px = m => Math.abs(m / R.L * r.width - (e.clientX - r.left)), a = px(R.parts[R.sel.i].a), b = px(R.parts[R.sel.j].b); drag = Math.min(a, b) < 26 ? { end: a < b ? 'a' : 'b', moved: true } : { from: at(e), x: e.clientX }; });
    el.addEventListener('pointermove', e => { if (!drag) return; const m = at(e), k = partAt(m); let { i, j } = R.sel; if (!drag.moved) { if (Math.abs(e.clientX - drag.x) < 9) return; drag.moved = true; } if (drag.end === 'a') i = Math.min(k, j); else if (drag.end === 'b') j = Math.max(k, i); else { const f = partAt(drag.from); i = Math.min(f, k); j = Math.max(f, k); } if (i !== R.sel.i || j !== R.sel.j) pick(i, j); });
    const up = e => { if (drag && !drag.moved && e.type === 'pointerup') pickSec(secAt(at(e))); drag = null; }; el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    C.map().on('click', e => { if (!R || !R.sel) return; let b = 40, k = -1; for (let i = 0; i < R.D.length; i += 2) { const p = C.map().project([R.xy[2 * i], R.xy[2 * i + 1]]), d = Math.hypot(p.x - e.point.x, p.y - e.point.y); if (d < b) { b = d; k = i; } } if (k >= 0) pickSec(secAt(R.D[k])); });
    document.addEventListener('visibilitychange', () => { if (document.hidden) flush(false); });
  }
  return { begin, add, finish, tidy, savePlan, show, open, wire, list, put, get recap() { return R; }, get rec() { return rec; } };
};
})();
