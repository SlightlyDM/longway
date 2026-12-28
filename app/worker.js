/* Long Way: background worker. Loads road blocks, plans trips, handles rerouting,
   live traffic and ratings, so the map never stutters. */
/* global LW */
if (typeof importScripts === 'function') importScripts('router.js');
const RADw = Math.PI / 180;
let base = '', man = null, bundle = null, prefs = {}, ratings = [];
let graph = null, graphKey = '', planner = null, trip = null, lastFun = new Set(), missing = 0;
const cache = new Map();                              // decoded blocks, newest last

const send = (type, data = {}, tr) => self.postMessage({ type, ...data }, tr || []);
const say = (id, f) => send('progress', { id, f });

async function bytes(path) {
  if (bundle) { const b = bundle[path]; if (!b) return null; return Uint8Array.from(atob(b), c => c.charCodeAt(0)); }
  const r = await fetch(base + path);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('offline');
  return new Uint8Array(await r.arrayBuffer());
}
async function gunzip(u8) {
  if (u8[0] !== 0x1f || u8[1] !== 0x8b) return u8;     // some servers unpack it for us
  return new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}

/* ------------------------------------------------------- choosing blocks */
const lat4 = (y, n) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) / RADw;
function gap(z, x, y, p) {                             // meters from a point to a block
  const n = 2 ** z, w = x / n * 360 - 180, e = (x + 1) / n * 360 - 180, s = lat4(y + 1, n), t = lat4(y, n);
  return LW.hav(Math.max(s, Math.min(t, p.lat)), Math.max(w, Math.min(e, p.lon)), p.lat, p.lon);
}
function pick(A, B, D, locals) {
  const o = [];
  for (const k in man.g1) { const [x, y] = k.split('/').map(Number), d = gap(10, x, y, A) + gap(10, x, y, B); if (d <= D) o.push([d, 'g1/' + k, man.g1[k]]); }
  o.sort((a, b) => a[0] - b[0]);
  let sum = 0; const out = [];
  for (const [, k, s] of o) { sum += s; if (sum > 28e6) break; out.push(k); }
  for (const k in man.g2) { const [x, y] = k.split('/').map(Number); if (locals.some(p => gap(11, x, y, p) < 2500)) out.push('g2/' + k); }
  return out;
}
async function load(keys, id, f0, f1) {
  const key = keys.slice().sort().join(); if (graph && graphKey === key) return;
  let done = 0; missing = 0;
  const need = keys.filter(k => !cache.has(k)), q = need.slice();
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (q.length) {
      const k = q.pop();
      try { const b = await bytes('data/' + k + '.bin'); if (b) cache.set(k, LW.decodeBlock(await gunzip(b))); } catch (e) { missing++; }
      say(id, f0 + (f1 - f0) * ++done / need.length);
    }
  }));
  const bl = keys.sort().filter(k => cache.has(k)).map(k => { const b = cache.get(k); cache.delete(k); cache.set(k, b); return { key: k, b }; });
  if (!bl.length) throw new Error('nodata');
  graph = new LW.Graph(bl); graphKey = key; planner = null;
  while (cache.size > Math.max(160, keys.length)) cache.delete(cache.keys().next().value);
}

/* ----------------------------------------------------------- preferences */
// what thumbs up / down say about taste: a gentle nudge to the four dials
const TYPICAL = { C: .35, H: .3, Q: .6, S: .4 }, DIAL = { C: 'curves', H: 'hills', Q: 'quiet', S: 'scenery' };
function learned() {
  const w = {}, up = ratings.filter(r => r.v > 0), dn = ratings.filter(r => r.v < 0), k0 = ratings.length / (ratings.length + 6);
  for (const k in TYPICAL) {
    // a long stretch picked out after the ride says more than one tap on the way past
    const big = r => Math.max(1, Math.min(4, (r.m || 0) / 2400)), m = (a, d) => a.length ? a.reduce((s, r) => s + r[k] * big(r), 0) / a.reduce((s, r) => s + big(r), 0) : d;
    w[DIAL[k]] = Math.max(.6, Math.min(1.5, 1 + 1.1 * k0 * (m(up, TYPICAL[k]) - m(dn, up.length ? TYPICAL[k] : m(up, TYPICAL[k])))));
  }
  return w;
}
function usePrefs(delays) {
  const w = {}, l = learned(); for (const k in l) w[k] = (prefs.weights ? prefs.weights[k] : 1) * l[k];
  const rm = new Map(); for (const r of ratings) for (const k of r.keys) rm.set(k, r.v);
  const p = { weights: w, avoid: prefs.avoid, ratings: rm, when: prefs.when ? new Date(prefs.when) : new Date(), delays };
  if (planner && planner.g === graph) planner.setPrefs(p); else planner = new LW.Planner(graph, p);
}

/* ------------------------------------------------------------- planning */
function pack(res, A, B, extra) {
  const r = planner.finish(res, A, B);
  r.partial = missing > 0; r.budget = extra; r.trafficDelay = 0;
  return r;
}
// Trips already worked out for the same start and finish. Sliding to more time should never show something worse than before.
let found = { key: '', list: [] };
async function plan(m) {
  const id = m.id, to = m.loop ? m.from : m.to, L = LW.hav(m.from.lat, m.from.lon, to.lat, to.lon), locals = [m.from, to];
  const wide = m.loop ? m.extra * 15.5 / 1.1 : L * 1.15 + m.extra * 15.5 + 8000;
  say(id, .03);
  await load(pick(m.from, to, Math.max(wide, L * 1.25 + 12000), locals), id, .03, .5);
  usePrefs(m.delays && delaysToSegments(m.delays));
  let A = planner.snap(m.from.lat, m.from.lon, { heading: m.heading, max: m.heading != null ? 200 : 4000 }) || planner.snap(m.from.lat, m.from.lon, { max: 4000 });
  let B = m.loop ? null : planner.snap(to.lat, to.lon, { max: 6000 });
  if (!A) throw new Error('nostart'); if (!m.loop && !B) throw new Error('noend');
  if (!m.another) lastFun = new Set();
  const o = { progress: f => say(id, .5 + f * .45), toward: m.toward, dim: lastFun.size ? lastFun : null };
  let res = planner.plan(A, B, m.extra, o);
  if (!res) throw new Error('noroute');
  if (!m.another && !m.delays && m.heading == null) {
    const key = JSON.stringify([m.from, to, !!m.loop, m.toward, prefs, ratings.length && ratings[ratings.length - 1].t, ratings.length]); if (found.key !== key) found = { key, list: [] };
    const d0 = m.loop ? 0 : res.direct.m.time, lim = d0 + m.extra * 1.02 + 30, old = found.list.filter(q => q.time <= lim && (!m.loop || q.time > m.extra * .75)).sort((a, b) => b.J - a.J)[0];
    found.list.push({ J: res.m.J, time: res.m.time, ds: Array.from(res.ds), A, B, blocks: graphKey }); if (found.list.length > 14) found.list.shift();
    if (old && old.J > res.m.J + 2) { await load(old.blocks.split(','), id, .95, .98); usePrefs(); A = old.A; B = old.B; res = { ds: old.ds, m: planner.measure(old.ds, A, B || A), direct: { m: { time: d0 } }, chains: [] }; }
  }
  let tr = null;
  if (m.key) {
    try {
      tr = await liveTraffic(m.key, planner.finish(res, A, B || A));
      if (tr && (tr.closed || tr.delay > 150)) {
        usePrefs(tr.map); const r2 = planner.plan(A, B, m.extra, o);
        if (r2) { res = r2; const t2 = await liveTraffic(m.key, planner.finish(res, A, B || A)); if (t2) tr = { ...t2, dodged: Math.max(0, tr.delay - t2.delay) }; }
      }
    } catch (e) { tr = { error: String(e.message || e) }; }
  }
  const out = pack(res, A, B || A, m.extra);
  if (tr) { out.traffic = { error: tr.error, delay: tr.delay || 0, dodged: tr.dodged || 0, closed: tr.closed }; out.trafficDelay = tr.delay || 0; }
  trip = { ds: res.ds, A, B: B || A, loop: !!m.loop, blocks: graphKey };
  for (const d of res.ds) if (planner.f[d >> 1] > .3) lastFun.add(d >> 1);
  reply(id, out);
}
function reply(id, r) {
  r.save = { blocks: graphKey, ds: Array.from(trip.ds), A: trip.A, B: trip.B, loop: trip.loop, build: man.build };
  send('route', { id, route: r }, [r.xy.buffer, r.cum.buffer, r.tcum.buffer, r.ds.buffer]);
}
async function rejoin(m) {
  if (!trip) throw new Error('notrip');
  await load(trip.blocks.split(','), m.id, 0, .3);
  if (!planner) usePrefs();
  const A = planner.snap(m.from.lat, m.from.lon, { heading: m.heading, max: 400, any: true });
  if (!A) throw new Error('nostart');
  // the local streets around here may not be loaded yet
  let res = planner.rejoin(A, trip.ds, m.seg, trip.B);
  if (!res) {
    const extra = pick(m.from, trip.B, 0, [m.from]).filter(k => k.startsWith('g2/'));
    const all = [...new Set([...trip.blocks.split(','), ...extra])];
    if (all.length > trip.blocks.split(',').length) {
      // block order changes segment numbers, so carry the rest of the trip across by position
      const old = graph, rest = trip.ds.slice(m.seg).map(d => [old.key(d >> 1), old.lon[old.head(d)], old.lat[old.head(d)]]);
      await load(all, m.id, .3, .5); usePrefs();
      const ix = new Map(); for (let e = 0; e < graph.M; e++) ix.set(graph.key(e), e);
      const ds = []; for (const [k, x, y] of rest) { const e = ix.get(k); if (e === undefined) continue; const h = graph.head(2 * e); ds.push(graph.lon[h] === x && graph.lat[h] === y ? 2 * e : 2 * e + 1); }
      trip.ds = ds; trip.blocks = graphKey;
      const B = planner.snap(trip.B.lat, trip.B.lon, { any: true }); if (B) trip.B = B;
      const A2 = planner.snap(m.from.lat, m.from.lon, { heading: m.heading, max: 400, any: true });
      res = A2 && planner.rejoin(A2, ds, 0, trip.B);
      if (res) { trip.ds = res.ds; trip.A = A2; const r = pack(res, A2, trip.B, 0); return reply(m.id, r); }
    }
    throw new Error('replan');
  }
  trip.ds = res.ds; trip.A = A;
  reply(m.id, pack(res, A, trip.B, 0));
}
async function restore(m) {
  const s = m.save; if (s.build !== man.build) throw new Error('stale');
  await load(s.blocks.split(','), m.id, 0, .9); if (missing) throw new Error('offline');
  usePrefs(); trip = { ds: s.ds, A: s.A, B: s.B, loop: s.loop, blocks: graphKey };
  reply(m.id, pack({ ds: s.ds }, s.A, s.B, 0));
}

/* ------------------------------------------------- street search, no signal needed */
const SHORT = { st: 'street', rd: 'road', dr: 'drive', ln: 'lane', blvd: 'boulevard', pkwy: 'parkway', hwy: 'highway', ct: 'court', cir: 'circle', ave: 'avenue', pl: 'place', trl: 'trail', n: 'north', s: 'south', e: 'east', w: 'west' };
const words = t => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f.']/g, '').replace(/\b(fm|rm|cr|sh|us|tx|i|pr)[ -]?(\d+)/g, '$1 $2').split(/[^a-z0-9]+/).filter(Boolean).map(x => SHORT[x] || x);
async function streets(m) {
  const c = { lat: m.lat, lon: m.lon }, q = words(m.q.replace(/^\s*\d+\s+(?=\D)/, '')), hit = new Map();
  if (!q.length) return send('streets', { id: m.id, list: [] });
  const keys = []; for (const [d, z, n] of [['g1', 10, man.g1], ['g2', 11, man.g2]]) for (const k in n) { const [x, y] = k.split('/').map(Number), g = gap(z, x, y, c); if (g < 32000) keys.push([g, d + '/' + k]); }
  keys.sort((a, b) => a[0] - b[0]);
  await Promise.all(keys.slice(0, 40).map(async ([, k]) => { if (!cache.has(k)) try { const b = await bytes('data/' + k + '.bin'); if (b) cache.set(k, LW.decodeBlock(await gunzip(b))); } catch (e) { /* not saved */ } }));
  for (const [, k] of keys.slice(0, 40)) {
    const b = cache.get(k); if (!b) continue;
    const good = b.names.map(([rf, nm]) => { const w = words(rf + ' ' + nm); return q.every(t => w.some(x => x.startsWith(t))); }); if (!good.includes(true)) continue;
    for (let i = 0; i < b.m; i++) {
      if (!good[b.name[i]]) continue; const [rf, nm] = b.names[b.name[i]], name = nm && rf ? `${nm} (${rf})` : nm || rf, la = b.lat[b.a[i]] / 1e6, lo = b.lon[b.a[i]] / 1e6, d = LW.hav(c.lat, c.lon, la, lo), key = name + Math.round(la * 12) + ',' + Math.round(lo * 12), h = hit.get(key);
      if (!h || d < h.d) hit.set(key, { name, lat: la, lon: lo, d });
    }
  }
  send('streets', { id: m.id, list: [...hit.values()].sort((a, b) => a.d - b.d).slice(0, 8) });
}

async function where(m) {                             // nearest named road to a pinned spot
  const p = { lat: m.lat, lon: m.lon }; let best = null;
  for (const [d, z, n] of [['g1', 10, man.g1], ['g2', 11, man.g2]]) for (const k in n) {
    const [x, y] = k.split('/').map(Number); if (gap(z, x, y, p) > 800) continue; const key = d + '/' + k;
    if (!cache.has(key)) try { const b = await bytes('data/' + key + '.bin'); if (b) cache.set(key, LW.decodeBlock(await gunzip(b))); } catch (e) { continue; }
    const b = cache.get(key); if (!b) continue; let q = 0;
    for (let i = 0; i < b.m; i++) {
      const [rf, nm] = b.names[b.name[i]]; let X = Math.round(b.lon[b.a[i]] / 10), Y = Math.round(b.lat[b.a[i]] / 10);
      for (let j = 0; j <= b.gc[i]; j++) { if (rf || nm) { const D = LW.hav(p.lat, p.lon, Y / 1e5, X / 1e5); if (!best || D < best.D) best = { D, name: rf || nm }; } if (j < b.gc[i]) { X += b.gx[q + j]; Y += b.gy[q + j]; } }
      q += b.gc[i];
    }
  }
  send('where', { id: m.id, name: best && best.D < 1200 ? best.name : '' });
}

/* ------------------------------------------------------------ looking back on a drive
   Lays a recorded track (or a planned line) back onto the roads, so each part has a name, a score and a height,
   and can be rated. Uses its own copy of the roads, so a trip that is planned or under way is left alone. */
async function recap(m) {
  const X = m.lon, Y = m.lat, N0 = X.length, at = [0], K = Math.cos(Y[0] * RADw) * 111320, KY = 110574;
  for (let i = 1; i < N0; i++) if (Math.hypot((X[i] - X[at[at.length - 1]]) * K, (Y[i] - Y[at[at.length - 1]]) * KY) >= 18 || i === N0 - 1) at.push(i);
  const n = at.length, D = new Float64Array(n), x = at.map(i => X[i]), y = at.map(i => Y[i]); for (let i = 1; i < n; i++) D[i] = D[i - 1] + LW.hav(y[i - 1], x[i - 1], y[i], x[i]);
  // roads around the track
  const want = new Set(), tile = (z, lo, la) => { const q = 2 ** z, s = Math.sin(la * RADw); return Math.floor((lo + 180) / 360 * q) + '/' + Math.floor((.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * q); };
  for (let i = 0; i < n; i += 3) for (const [dx, dy] of [[0, 0], [.004, 0], [-.004, 0], [0, .004], [0, -.004]]) { const a = tile(10, x[i] + dx, y[i] + dy), b = tile(11, x[i] + dx, y[i] + dy); if (a in man.g1) want.add('g1/' + a); if (b in man.g2) want.add('g2/' + b); }
  // a road is filed under the square it starts in, so one that crosses this track may start next door
  for (const k of [...want]) if (k[1] === '1') { const [a, b] = k.slice(3).split('/').map(Number); for (let i = -1; i < 2; i++) for (let j = -1; j < 2; j++) if (`${a + i}/${b + j}` in man.g1) want.add(`g1/${a + i}/${b + j}`); }
  let lost = 0, done = 0; const q = [...want].filter(k => !cache.has(k)), total = q.length || 1;
  await Promise.all(Array.from({ length: 8 }, async () => { while (q.length) { const k = q.pop(); try { const b = await bytes('data/' + k + '.bin'); if (b) cache.set(k, LW.decodeBlock(await gunzip(b))); } catch (e) { lost++; } say(m.id, .6 * ++done / total); } }));
  const bl = [...want].sort().filter(k => cache.has(k)).map(k => ({ key: k, b: cache.get(k) })); if (!bl.length) throw new Error(lost ? 'offline' : 'nodata');
  const g = new LW.Graph(bl), hit = LW.trace(g, x, y, D); say(m.id, .9);
  // score them with today's taste, but without the ratings, so a thumb doesn't move the number it was judging
  const w = {}, l = learned(), rated = new Map(); for (const k in l) w[k] = (prefs.weights ? prefs.weights[k] : 1) * l[k]; for (const r of ratings) for (const k of r.keys) rated.set(k, r.v);
  const parts = hit.parts.map(p => {
    if (p.d < 0) return { ...p, name: '', f: 0, keys: [], v: 0 };
    const e = p.d >> 1, lb = g.labels[g.lab[e]], key = g.key(e);
    return { a: p.a, b: p.b, i: p.i, j: p.j, name: lb.ref || lb.name || '', long: lb.ref && lb.name !== lb.ref ? lb.name : '', keys: [key, ...p.via.map(z => g.key(z >> 1))], v: rated.get(key) || 0, mph: g.mph[e], posted: !!(g.flg[e] & LW.FLAG.POSTED), cls: g.cls[e],
      f: LW.fun(g.C[e] / 50, g.H[e] / 50, g.Q[e] / 50, g.S[e] / 50, g.mph[e], g.cls[e], g.flg[e], g.sig[e] / 10, w), C: g.C[e] / 50, H: g.H[e] / 50, Q: g.Q[e] / 50, S: g.S[e] / 50 };
  });
  const xy = new Float64Array(2 * n); for (let i = 0; i < n; i++) { xy[2 * i] = x[i]; xy[2 * i + 1] = y[i]; }
  const segs = parts.map(p => ({ a: p.i, b: p.j, mph: p.mph || 30 }));
  send('recap', { id: m.id, r: { xy, D, at: Uint32Array.from(at), Z: hit.Z, parts, curves: LW.bends({ xy, cum: D, segs }, []).length, partial: lost > 0 } });
}

/* --------------------------------------------------------------- ratings */
function rate(m) {
  // the stretch just driven: same road, up to about 1.5 miles back
  const ds = trip.ds, keys = []; let back = 0, C = 0, H = 0, Q = 0, S = 0;
  const g = graph, e0 = ds[m.seg] >> 1, lb = g.lab[e0];
  for (let i = m.seg; i >= 0 && back < 2400; i--) {
    const e = ds[i] >> 1; if (g.lab[e] !== lb && back > 400) break;
    const L = g.len[e]; keys.push(g.key(e)); back += L; C += g.C[e] / 50 * L; H += g.H[e] / 50 * L; Q += g.Q[e] / 50 * L; S += g.S[e] / 50 * L;
  }
  const l = g.labels[lb];
  send('rated', { id: m.id, r: { v: m.v, name: l.ref || l.name || 'This road', keys, C: C / back, H: H / back, Q: Q / back, S: S / back, t: Date.now() } });
}

/* ---------------------------------------------------------- live traffic
   Sends the planned path to TomTom and gets back delays along that same path. */
async function liveTraffic(key, r) {
  if (bundle) return null;
  const n = r.cum.length, step = Math.max(400, r.meters / 400), pts = []; let nx = 0;
  for (let i = 0; i < n; i++) if (r.cum[i] >= nx || i === n - 1) { pts.push({ latitude: +r.xy[2 * i + 1].toFixed(6), longitude: +r.xy[2 * i].toFixed(6) }); nx = r.cum[i] + step; }
  const a = pts[0], z = pts[pts.length - 1];
  const u = `https://api.tomtom.com/maps/orbis/routing/calculateRoute/${a.latitude},${a.longitude}:${z.latitude},${z.longitude}/json?apiVersion=2&traffic=live&sectionType=traffic&travelMode=car&key=${encodeURIComponent(key)}`;
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 9000);
  let j;
  try {
    const q = await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ supportingPoints: pts }), signal: ctl.signal });
    if (q.status === 401 || q.status === 403) throw new Error('key'); if (!q.ok) throw new Error('http ' + q.status);
    j = await q.json();
  } finally { clearTimeout(t); }
  return readTraffic(j, r);
}
function readTraffic(j, r) {
  const rt = j.routes && j.routes[0]; if (!rt) return null;
  const P = []; for (const l of rt.legs || []) for (const p of l.points || []) P.push(p);
  const map = new Map(); let delay = 0, closed = 0, from = 0;
  const at = p => {                                    // where on our path is this point
    let b = 0, bd = Infinity; const k = Math.cos(p.latitude * RADw);
    for (let i = from; i < r.cum.length; i++) { const d = Math.hypot((r.xy[2 * i] - p.longitude) * k, r.xy[2 * i + 1] - p.latitude); if (d < bd) { bd = d; b = i; } }
    return bd < .003 ? b : -1;
  };
  for (const s of (rt.sections || []).filter(s => /traffic/i.test(s.sectionType || ''))) {
    const p0 = P[s.startPointIndex], p1 = P[s.endPointIndex]; if (!p0 || !p1) continue;
    const i0 = at(p0), i1 = at(p1); if (i0 < 0 || i1 <= i0) continue; from = i0;
    const seg = r.segs.filter(q => q.b > i0 && q.a < i1), d = s.delayInSeconds || 0, shut = s.simpleCategory === 'ROAD_CLOSURE';
    if (shut) closed++; delay += d;
    for (const q of seg) map.set(q.e, shut ? Infinity : (map.get(q.e) || 0) + d / seg.length);
  }
  return { delay, closed, map };
}
async function traffic(m) { const r = m.route; const t = await liveTraffic(m.key, r); send('traffic', { id: m.id, delay: t ? t.delay : 0, closed: t ? t.closed : 0, map: t ? [...t.map] : [] }); }
const delaysToSegments = list => new Map(list);

/* ------------------------------------------------------------ messages */
let chain = Promise.resolve();
const jobs = { plan, recap, rejoin, restore, rate: async m => rate(m), traffic, streets, where };
self.onmessage = ev => {
  const m = ev.data;
  if (m.type === 'init') { base = m.base || ''; bundle = m.bundle || null; man = m.man; send('ready'); return; }
  if (m.type === 'prefs') { prefs = m.prefs; ratings = m.ratings || []; send('learned', { w: learned(), n: ratings.length }); return; }
  chain = chain.then(() => jobs[m.type](m)).catch(e => send('error', { id: m.id, error: e.message, detail: e.stack }));
};
self.LWtest = { readTraffic, pick, learned };
