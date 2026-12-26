// The best three hours in Texas: runs the app's own planner from towns all over the state and ranks the trips by average score
const fs = require('fs'), BASE = 'https://slightlydm.github.io/longway/', HRS = 3, SEC = HRS * 3600;
require('../app/router.js'); const LW = globalThis.LW; require('../app/gpx.js');
const real = fetch, mem = new Map();
globalThis.fetch = async (u, o) => { u = String(u); if (!u.startsWith(BASE)) return real(u, o); if (!mem.has(u)) { let r; for (let i = 0; i < 4; i++) { try { r = await real(u); break; } catch (e) { await new Promise(s => setTimeout(s, 800 * (i + 1))); } } mem.set(u, r.ok ? new Uint8Array(await r.arrayBuffer()) : null); } const b = mem.get(u); return b ? new Response(b) : new Response('', { status: 404 }); };
const wait = new Map(); let id = 0; const self = { postMessage(m) { const w = wait.get(m.id); if (w && (m.type === 'route' || m.type === 'error')) { wait.delete(m.id); w(m); } } }; self.LW = LW;
new Function('self', 'importScripts', 'LW', fs.readFileSync(__dirname + '/../app/worker.js', 'utf8'))(self, undefined, LW);
const ask = d => new Promise(ok => { d.id = ++id; wait.set(d.id, ok); self.onmessage({ data: { type: 'plan', ...d } }); });
const worth = f => Math.max(0, Math.min(1, (f - .15) / .45));
const look = r => { let s = 0, w = 0, t = 0; const seen = new Set(), runs = []; for (const g of r.segs) { const x = r.tcum[g.b] - r.tcum[g.a], L = r.cum[g.b] - r.cum[g.a]; t += x; if (!seen.has(g.e)) { s += g.f * x; w += worth(g.f) * x; } seen.add(g.e); } return { avg: 100 * s / r.seconds, good: w / 60, min: r.seconds / 60, mi: r.meters / 1609.34, fun: r.funMeters / 1609.34, climb: r.climb * 3.281, unk: r.unknownSurface / 1609, gravel: r.gravel / 1609 }; };
const line = (n, q, r) => `${q.avg.toFixed(1)} avg | ${q.good.toFixed(0)} good min | ${q.min.toFixed(0)} min ${q.mi.toFixed(0)} mi, ${q.fun.toFixed(0)} mi over 40, ${q.climb.toFixed(0)} ft, unknown surface ${q.unk.toFixed(1)}, gravel ${q.gravel.toFixed(1)} | ${n} | ${r.best.map(b => b.name + ' ' + (b.m / 1609).toFixed(0)).join(', ')}`;
(async () => {
  const man = await (await fetch(BASE + 'data/manifest.json')).json(), places = await (await fetch(BASE + 'data/places.json')).json();
  self.onmessage({ data: { type: 'init', base: BASE, man } }); self.onmessage({ data: { type: 'prefs', prefs: { weights: { curves: 1, hills: 1, quiet: 1, scenery: 1 }, avoid: { gravel: true, tolls: true, freeways: false, streets: true }, when: '2026-12-26T09:00:00' }, ratings: [] } });
  // where the good roads are thick on the ground
  const gun = async u => new Uint8Array(await new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()), cell = {}; const keys = Object.keys(man.g1);
  for (let i = 0; i < keys.length; i += 16) await Promise.all(keys.slice(i, i + 16).map(async k => { const b = LW.decodeBlock(await gun(new Uint8Array(await (await fetch(BASE + 'data/g1/' + k + '.bin')).arrayBuffer()))); let s = 0; for (let e = 0; e < b.m; e++) s += b.t[e] / 10 * worth(LW.fun(b.C[e] / 50, b.H[e] / 50, b.Q[e] / 50, b.S[e] / 50, b.mph[e], b.cls[e], b.flg[e], b.sig[e] / 10, LW.DEFAULT_WEIGHTS)) ** 1.5; cell[k] = s; }));
  const near = k => { const [x, y] = k.split('/').map(Number); let s = 0; for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) s += (cell[`${x + i}/${y + j}`] || 0) * (i || j ? .7 : 1); return s; };
  const top = keys.map(k => [near(k), k]).sort((a, b) => b[0] - a[0]).slice(0, 110), n = 1024, LL = k => { const [x, y] = k.split('/').map(Number); return { lon: (x + .5) / n * 360 - 180, lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + .5) / n))) * 180 / Math.PI }; };
  const starts = new Map(); for (const [, k] of top) { const c = LL(k); const near = places.filter(p => ['city', 'town', 'village', 'hamlet'].includes(p[1])).map(p => [LW.hav(c.lat, c.lon, p[3], p[2]), p]).filter(q => q[0] < 26000); near.sort((a, b) => (['city', 'town', 'village', 'hamlet'].indexOf(a[1][1]) - ['city', 'town', 'village', 'hamlet'].indexOf(b[1][1])) || a[0] - b[0]); for (const [, p] of near.slice(0, 3)) starts.set(p[0] + p[2], p); }
  const S = [...starts.values()]; console.log(S.length, 'starting towns'); const loops = [], t0 = Date.now();
  for (const p of S) { const m = await ask({ from: { lat: p[3], lon: p[2] }, loop: true, extra: SEC }); if (m.type === 'error') continue; const q = look(m.route); if (q.min > 150) loops.push({ p, q, r: m.route }); }
  loops.sort((a, b) => b.q.avg - a.q.avg); console.log(`${loops.length} loops tried in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  // the best starts get another go in each direction
  for (const l of loops.slice(0, 14)) for (const toward of [0, 90, 180, 270]) { const m = await ask({ from: { lat: l.p[3], lon: l.p[2] }, loop: true, extra: SEC, toward }); if (m.type === 'error') continue; const q = look(m.route); if (q.min > 150) loops.push({ p: l.p, q, r: m.route, toward }); }
  loops.sort((a, b) => b.q.avg - a.q.avg); console.log('BEST LOOPS'); for (const l of loops.slice(0, 22)) console.log('L', line(`${l.p[0]}${l.toward === undefined ? '' : ' heading ' + 'NESW'[l.toward / 90]}`, l.q, l.r));
  // one-way trips between towns in the best country
  const T = [...new Map(loops.slice(0, 60).map(l => [l.p[0], l.p])).values()].slice(0, 26), ways = [], t1 = Date.now();
  for (let i = 0; i < T.length; i++) for (let j = 0; j < T.length; j++) { if (i === j) continue; const a = T[i], b = T[j], d = LW.hav(a[3], a[2], b[3], b[2]); if (d < 45000 || d > 150000 || Date.now() - t1 > 1500e3) continue;
    const f = { lat: a[3], lon: a[2] }, to = { lat: b[3], lon: b[2] }, m0 = await ask({ from: f, to, extra: 0 }); if (m0.type === 'error' || m0.route.seconds > SEC - 600) continue; const m = await ask({ from: f, to, extra: SEC - m0.route.seconds }); if (m.type === 'error') continue; const q = look(m.route); if (q.min > 150) ways.push({ a, b, q, r: m.route, extra: SEC - m0.route.seconds }); }
  ways.sort((a, b) => b.q.avg - a.q.avg); console.log(`${ways.length} one-way trips tried in ${((Date.now() - t1) / 1000).toFixed(0)} s`, 'BEST ONE-WAY'); for (const w of ways.slice(0, 18)) console.log('W', line(`${w.a[0]} to ${w.b[0]}`, w.q, w.r));
  // the winner of each, road by road
  const story = r => { const o = []; for (const g of r.segs) { const L = (r.cum[g.b] - r.cum[g.a]) / 1609, st = r.steps.filter(s => s.i <= g.a).pop(), n = (st && st.road) || '?', l = o[o.length - 1]; if (l && l.n === n) { l.L += L; l.s += g.f * L; } else o.push({ n, L, s: g.f * L }); } return o.filter(x => x.L > .4).map(x => `${x.n} ${x.L.toFixed(1)} mi (${(100 * x.s / x.L).toFixed(0)})`).join(' > '); };
  for (const l of loops.slice(0, 3)) console.log('STORY loop', l.p[0], l.p[3], l.p[2], '::', story(l.r)); for (const w of ways.slice(0, 3)) console.log('STORY way', w.a[0], 'to', w.b[0], '::', story(w.r));
  const L = loops[0], Wy = ways[0]; fs.writeFileSync('/tmp/win.json', JSON.stringify({ loop: { from: { name: L.p[0], lat: L.p[3], lon: L.p[2] }, toward: L.toward === undefined ? '' : String(L.toward) }, way: { from: { name: Wy.a[0], lat: Wy.a[3], lon: Wy.a[2] }, to: { name: Wy.b[0], lat: Wy.b[3], lon: Wy.b[2] }, extra: Wy.extra } }));
  console.log('WIN', fs.readFileSync('/tmp/win.json', 'utf8')); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
