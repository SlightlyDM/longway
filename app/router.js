/* Long Way: route planning core. No page or network code in here, so it runs the
   same in the phone's background worker and in the tests.

   How a fun route is found:
   1. Fastest way there sets the baseline time.
   2. Every road reachable within (baseline + extra time) is considered.
   3. The best stretches are threaded into the trip one at a time, each time
      picking the one that adds the most fun for the minutes it costs, until the
      extra time runs out or nothing left is worth the detour. */
(function (root) {
'use strict';
const LW = root.LW = root.LW || {};
const F = LW.FLAG = { ONEWAY: 1, LINK: 2, TOLL: 4, ROUNDABOUT: 8, UNPAVED: 16, SURFUNK: 32, URBAN: 64, COUNT: 128, FORD: 256, BRIDGE: 512, POSTED: 1024, FRONT: 2048 };
const FERRY = 8, INF = Infinity, RAD = Math.PI / 180;

const hav = LW.hav = (lat1, lon1, lat2, lon2) => {
  const a = Math.sin((lat2 - lat1) * RAD / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin((lon2 - lon1) * RAD / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, a)));
};
const bearing = LW.bearing = (lat1, lon1, lat2, lon2) => {
  const y = (lon2 - lon1) * Math.cos((lat1 + lat2) / 2 * RAD), x = lat2 - lat1;
  return (Math.atan2(y, x) / RAD + 360) % 360;
};
const norm = LW.norm = a => { a = (a + 180) % 360; if (a < 0) a += 360; return a - 180; };
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;

/* ------------------------------------------------------------ fun formula
   Same as fun_score() in build/build_data.py, plus your own dials. */
const CLS_K = [.05, .6, .9, 1, 1, 1, .7, .1, 0];
LW.DEFAULT_WEIGHTS = { curves: 1, hills: 1, quiet: 1, scenery: 1 };
LW.fun = function (C, H, Q, S, mph, cls, flg, sigKm, w) {
  const ch = 1 - (1 - Math.min(.97, .95 * w.curves * C)) * (1 - Math.min(.9, .55 * w.hills * H)) * (1 - Math.min(.7, .25 * w.scenery * S));
  const gate = clamp((mph - 22) / 23, 0, 1);
  const quiet = Math.max(.1, 1 - .65 * w.quiet * (1 - Q));
  let k = CLS_K[cls];
  if (flg & F.LINK) k *= .2;
  if (flg & F.FRONT) k *= .25;
  if (flg & F.URBAN) k *= .75;
  if ((flg & F.SURFUNK) && cls >= 5) k *= .85;
  if (flg & F.UNPAVED) k *= .7;
  return clamp(ch * gate * quiet * k / (1 + .6 * sigKm), 0, 1);
};
// what counts as time well spent: nothing below .15, full marks from .6
const worth = f => clamp((f - .15) / .45, 0, 1);
// a minute spent driving a road for the second time takes away this many good minutes
const REP = 2;

/* ---------------------------------------------------------- block decoding */
LW.decodeBlock = function (u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (u8[0] !== 76 || u8[1] !== 87) throw new Error('bad road block');
  const hl = dv.getUint32(4, true);
  const h = JSON.parse(new TextDecoder().decode(u8.subarray(8, 8 + hl)));
  let p = 8 + hl;
  const { n, m } = h;
  const uv = () => { let r = 0, s = 1, b; do { b = u8[p++]; r += (b & 127) * s; s *= 128; } while (b & 128); return r; };
  const zz = () => { const v = uv(); return v % 2 ? -(v + 1) / 2 : v / 2; };
  const dz = (T, k) => { const o = new T(k); let v = 0; for (let i = 0; i < k; i++) { v += zz(); o[i] = v; } return o; };
  const uvs = (T, k) => { const o = new T(k); for (let i = 0; i < k; i++) o[i] = uv(); return o; };
  const by = k => { const o = u8.slice(p, p + k); p += k; return o; };
  const b = { n, m, names: h.names, rules: h.rules };
  b.lon = dz(Int32Array, n); b.lat = dz(Int32Array, n); b.ele = dz(Int16Array, n); b.nf = by(n);
  b.a = dz(Int32Array, m); b.b = new Int32Array(m); for (let i = 0; i < m; i++) b.b[i] = b.a[i] + zz();
  b.cls = by(m); b.flg = uvs(Uint16Array, m); b.mph = by(m); b.name = uvs(Uint32Array, m);
  b.len = uvs(Uint32Array, m); b.t = uvs(Uint32Array, m);
  b.C = by(m); b.H = by(m); b.Q = by(m); b.S = by(m); b.sig = by(m);
  b.up = uvs(Uint16Array, m); b.dn = uvs(Uint16Array, m);
  b.gc = uvs(Uint16Array, m);
  let tot = 0; for (let i = 0; i < m; i++) tot += b.gc[i];
  b.gx = new Int32Array(tot); b.gy = new Int32Array(tot);
  for (let i = 0; i < tot; i++) b.gx[i] = zz();
  for (let i = 0; i < tot; i++) b.gy[i] = zz();
  // signs and signals along the way, and a height every 250 m (road data from before December 27 has neither)
  const nx = h.x || 0; let q = 0; b.xs = new Uint32Array(nx); for (let i = 0; i < nx; i++) b.xs[i] = q += uv();
  b.xk = by(nx); b.xa = uvs(Uint32Array, nx); b.hc = new Uint8Array(m); b.hz = new Int16Array(h.h || 0);
  if (h.h) for (let i = 0, k = 0; i < m; i++) { const c = b.hc[i] = Math.min(255, Math.floor(b.len[i] / 250)); let z = b.ele[b.a[i]]; for (let j = 0; j < c; j++) b.hz[k++] = z += zz(); }
  return b;
};

/* ------------------------------------------------------------------- graph */
class Graph {
  // blocks: [{key:'g1/234/421', b: decoded}]
  constructor(blocks) {
    let N = 0, M = 0, P = 0, Z = 0;
    for (const { b } of blocks) { N += b.n; M += b.m; P += b.gx.length; Z += b.hz.length; }
    this.ctl = new Map(); this.ho = new Uint32Array(M + 1); this.hz = new Int16Array(Z); let hp = 0;
    this.M = M;
    const lon = new Int32Array(N), lat = new Int32Array(N), ele = new Int16Array(N), nf = new Uint8Array(N);
    let cap = 16; while (cap < N * 2) cap *= 2;
    const slot = new Int32Array(cap).fill(-1);
    const A = this.a = new Int32Array(M), B = this.b = new Int32Array(M);
    this.cls = new Uint8Array(M); this.flg = new Uint16Array(M); this.mph = new Uint8Array(M);
    this.len = new Float32Array(M); this.t = new Float32Array(M); this.lab = new Int32Array(M);
    for (const k of ['C', 'H', 'Q', 'S', 'sig']) this[k] = new Uint8Array(M);
    this.up = new Uint16Array(M); this.dn = new Uint16Array(M);
    this.go = new Uint32Array(M + 1); this.gx = new Int32Array(P); this.gy = new Int32Array(P);
    this.labels = []; const labIx = new Map();
    this.base = new Map();
    let n = 0, m = 0, g = 0;
    for (const { key, b } of blocks) {
      this.base.set(key, m);
      const map = new Int32Array(b.n);
      for (let i = 0; i < b.n; i++) {
        const x = b.lon[i], y = b.lat[i];
        let h = (Math.imul(x, 0x9E3779B1) ^ Math.imul(y, 0x85EBCA6B)) >>> 0; h = (h ^ h >>> 15) & cap - 1;
        while (slot[h] >= 0 && (lon[slot[h]] !== x || lat[slot[h]] !== y)) h = h + 1 & cap - 1;
        if (slot[h] < 0) { slot[h] = n; lon[n] = x; lat[n] = y; ele[n] = b.ele[i]; nf[n] = b.nf[i]; n++; }
        map[i] = slot[h];
      }
      const lm = b.names.map(([r, nm]) => {
        const k = r + '\u0001' + nm; let v = labIx.get(k);
        if (v === undefined) { v = this.labels.length; labIx.set(k, v); this.labels.push({ ref: r, name: nm }); }
        return v;
      });
      for (let i = 0; i < b.m; i++) {
        const e = m + i;
        A[e] = map[b.a[i]]; B[e] = map[b.b[i]];
        this.len[e] = b.len[i]; this.t[e] = b.t[i] / 10; this.lab[e] = lm[b.name[i]];
        this.go[e] = g; g += b.gc[i];
      }
      this.cls.set(b.cls, m); this.flg.set(b.flg, m); this.mph.set(b.mph, m);
      for (const k of ['C', 'H', 'Q', 'S', 'sig']) this[k].set(b[k], m);
      this.up.set(b.up, m); this.dn.set(b.dn, m);
      if (b.m) { this.gx.set(b.gx, this.go[m]); this.gy.set(b.gy, this.go[m]); }
      this.hz.set(b.hz, hp); for (let i = 0; i < b.m; i++) { this.ho[m + i] = hp; hp += b.hc[i]; }
      for (let i = 0; i < b.xs.length; i++) { const e = m + b.xs[i], c = this.ctl.get(e), v = { kind: b.xk[i] & 15, dir: b.xk[i] >> 4, at: b.xa[i] }; if (c) c.push(v); else this.ctl.set(e, [v]); }
      m += b.m;
    }
    this.go[M] = g; this.ho[M] = hp;
    this.N = n; this.lon = lon.subarray(0, n); this.lat = lat.subarray(0, n); this.ele = ele; this.nf = nf;
    // outgoing (tail -> directed segment); incoming is the same list with the direction bit flipped
    const D = 2 * M, off = this.off = new Int32Array(n + 1), adj = this.adj = new Int32Array(D);
    for (let e = 0; e < M; e++) { off[A[e] + 1]++; off[B[e] + 1]++; }
    for (let i = 0; i < n; i++) off[i + 1] += off[i];
    const w = off.slice(0, n);
    for (let e = 0; e < M; e++) { adj[w[A[e]]++] = 2 * e; adj[w[B[e]]++] = 2 * e + 1; }
    // compass direction leaving each end, measured about 20 m out
    const hs = this.hs = new Float32Array(D);
    for (let e = 0; e < M; e++) { hs[2 * e] = this._head(e, 0); hs[2 * e + 1] = this._head(e, 1); }
    this.turnRules = new Map();
    for (const { key, b } of blocks) {
      const m0 = this.base.get(key);
      for (const [i, z, x, y, j, only] of b.rules || []) {
        const k2 = (z === 10 ? 'g1/' : 'g2/') + x + '/' + y, m2 = this.base.get(k2);
        if (m2 === undefined) continue;
        const e1 = m0 + i, e2 = m2 + j;
        for (const d1 of [2 * e1, 2 * e1 + 1]) for (const d2 of [2 * e2, 2 * e2 + 1]) {
          if (this.head(d1) !== this.tail(d2)) continue;
          let r = this.turnRules.get(d1); if (!r) this.turnRules.set(d1, r = { no: new Set(), only: new Set() });
          (only ? r.only : r.no).add(d2);
        }
      }
    }
    this.D = D;
  }
  tail(d) { return d & 1 ? this.b[d >> 1] : this.a[d >> 1]; }
  head(d) { return d & 1 ? this.a[d >> 1] : this.b[d >> 1]; }
  deg(n) { return this.off[n + 1] - this.off[n]; }
  arrive(d) { return (this.hs[d ^ 1] + 180) % 360; }
  // [lon, lat, lon, lat, ...] for a segment in its stored direction
  coords(e) {
    const a = this.a[e], b = this.b[e], out = [this.lon[a] / 1e6, this.lat[a] / 1e6];
    let x = Math.round(this.lon[a] / 10), y = Math.round(this.lat[a] / 10);
    for (let i = this.go[e], z = this.go[e + 1]; i < z; i++) { x += this.gx[i]; y += this.gy[i]; out.push(x / 1e5, y / 1e5); }
    out.push(this.lon[b] / 1e6, this.lat[b] / 1e6);
    return out;
  }
  _head(e, back) {
    const c = this.coords(e), n = c.length / 2;
    const at = i => back ? n - 1 - i : i, k = Math.cos(c[1] * RAD) * 111320;
    const x0 = c[2 * at(0)], y0 = c[2 * at(0) + 1];
    let px = x0, py = y0, acc = 0;
    for (let i = 1; i < n; i++) {
      const x = c[2 * at(i)], y = c[2 * at(i) + 1], s = Math.hypot((x - px) * k, (y - py) * 110574);
      if (acc + s >= 20 || i === n - 1) {
        const r = s > 0 ? Math.min(1, (20 - acc) / s) : 1;
        return bearing(y0, x0, py + (y - py) * r, px + (x - px) * r);
      }
      acc += s; px = x; py = y;
    }
    return 0;
  }
  // heights in the order you'd drive it: [share of the way along, meters]
  heights(d) {
    const e = d >> 1, a = this.ho[e], k = this.ho[e + 1] - a, o = [[0, this.ele[this.tail(d)]]];
    for (let j = 0; j < k; j++) o.push([(j + 1) / (k + 1), this.hz[d & 1 ? a + k - 1 - j : a + j]]);
    o.push([1, this.ele[this.head(d)]]); return o;
  }
  // stable id for a segment that survives a data rebuild; used for ratings
  key(e) {
    const c = this.coords(e), i = (c.length >> 2) * 2;
    return Math.round(c[i] * 1e4) + ',' + Math.round(c[i + 1] * 1e4);
  }
}
LW.Graph = Graph;

/* -------------------------------------------------------------------- heap */
class Heap {
  constructor(cap = 1 << 16) { this.k = new Float64Array(cap); this.v = new Int32Array(cap); this.n = 0; }
  push(key, val) {
    if (this.n === this.k.length) { const k = new Float64Array(this.n * 2); k.set(this.k); this.k = k; const v = new Int32Array(this.n * 2); v.set(this.v); this.v = v; }
    const K = this.k, V = this.v; let i = this.n++;
    while (i > 0) { const p = i - 1 >> 2; if (K[p] <= key) break; K[i] = K[p]; V[i] = V[p]; i = p; }
    K[i] = key; V[i] = val;
  }
  pop() {
    const K = this.k, V = this.v, top = V[0]; this.topKey = K[0];
    const n = --this.n; if (!n) return top;
    const key = K[n], val = V[n]; let i = 0;
    for (;;) {
      let c = 4 * i + 1; if (c >= n) break;
      const z = Math.min(c + 4, n); let b = c;
      for (c++; c < z; c++) if (K[c] < K[b]) b = c;
      if (K[b] >= key) break;
      K[i] = K[b]; V[i] = V[b]; i = b;
    }
    K[i] = key; V[i] = val; return top;
  }
}

/* ----------------------------------------------------------------- planner */
class Planner {
  constructor(graph, prefs = {}) { this.g = graph; this.heap = new Heap(); this.setPrefs(prefs); this.runs = 0; }

  /* prefs: weights, avoid {gravel,tolls,freeways,streets}, ratings Map(key -> +1/-1),
     when (Date) for rush hour, delays Map(segment -> extra seconds, Infinity = closed) */
  setPrefs(p) {
    this.p = p;
    const g = this.g, M = g.M, w = Object.assign({}, LW.DEFAULT_WEIGHTS, p.weights), av = p.avoid || {};
    const f = this.f = new Float32Array(M), T = this.T = new Float32Array(M), av_ = this.av = new Float32Array(M);
    const now = p.when, hr = now ? now.getHours() + now.getMinutes() / 60 : 12, wk = now ? now.getDay() % 6 !== 0 : false;
    const rush = wk ? (hr >= 6.5 && hr < 9 ? 1 : hr >= 15.5 && hr < 18.75 ? 1.2 : hr >= 9 && hr < 15.5 ? .25 : 0) : (hr > 11 && hr < 18 ? .2 : 0);
    const rated = p.ratings && p.ratings.size ? p.ratings : null;
    for (let e = 0; e < M; e++) {
      const c = g.cls[e], fl = g.flg[e], Q = g.Q[e] / 50;
      let v = LW.fun(g.C[e] / 50, g.H[e] / 50, Q, g.S[e] / 50, g.mph[e], c, fl, g.sig[e] / 10, w);
      let t = g.t[e], m = 1;
      if (rush && (fl & F.URBAN) && Q < .45 && c < 6) t *= 1 + rush * .7 * (.45 - Q) / .45;
      if (av.gravel) {
        if (fl & F.UNPAVED) { m *= 8; v = 0; }
        else if ((fl & F.SURFUNK) && c >= 5 && !(fl & F.URBAN)) { m *= 1.35; v *= .5; }
      }
      if (av.tolls && (fl & F.TOLL)) m *= 12;
      if (av.freeways && c === 0) m *= 6;
      if (av.streets !== false && c >= 6 && (fl & F.URBAN)) m *= 1.6;
      if (fl & F.FORD) m *= 1.5;
      if (rated) {
        const r = rated.get(g.key(e));
        if (r > 0) v = Math.min(1, v * 1.25 + .15); else if (r < 0) v *= .2;
      }
      if (p.delays) { const x = p.delays.get(e); if (x === INF) m = 1e4; else if (x) t += x; }
      f[e] = v; T[e] = t; av_[e] = m;
    }
    this.mask = null;
  }

  weights(mu, dim) {          // cost of each segment when dull roads cost mu times extra
    const M = this.g.M, W = new Float32Array(M);
    for (let e = 0; e < M; e++) {
      let v = worth(this.f[e]); if (dim && dim.has(e)) v *= .15;
      W[e] = this.T[e] * this.av[e] * (1 + mu * (1 - v));
    }
    return W;
  }

  ok(d) { return !(d & 1) || !(this.g.flg[d >> 1] & F.ONEWAY); }

  // seconds lost turning from one directed segment into the next; Infinity if not allowed
  turn(d1, d2) {
    const g = this.g, n = g.head(d1), deg = g.deg(n);
    if ((d1 ^ d2) === 1) return deg === 1 ? 45 : INF;
    const r = g.turnRules.size ? g.turnRules.get(d1) : null;
    if (r && (r.no.has(d2) || (r.only.size && !r.only.has(d2)))) return INF;
    if (deg < 3) return 0;
    const e1 = d1 >> 1, e2 = d2 >> 1, a = norm(g.hs[d2] - (g.hs[d1 ^ 1] + 180)), x = Math.abs(a);
    const c1 = g.cls[e1], c2 = g.cls[e2];
    let s = g.nf[n] & 1 ? 8 : 0;
    if ((g.flg[e1] | g.flg[e2]) & (F.LINK | F.ROUNDABOUT)) return s + (x > 60 ? 3 : 0);
    if (x > 150) s += 14; else if (x > 40) s += a < 0 ? 7 : 4;
    if (c2 < c1 && c2 <= 4) s += 4;                                   // waiting to pull onto a bigger road
    return s;
  }

  /* One search outward from (or, with back=true, inward to) a set of starting segments.
     For every directed segment it keeps cost, real time and fun-seconds along the best path. */
  tree(seeds, W, back, o = {}) {
    this.runs++;
    const g = this.g, D = g.D, cost = new Float64Array(D).fill(INF), par = new Int32Array(D).fill(-1);
    const tm = new Float32Array(D), fn = new Float32Array(D), done = new Uint8Array(D), H = this.heap; H.n = 0;
    const { maxTime = INF, stop, mask } = o, T = this.T, f = this.f;
    for (const s of seeds) if (s.cost < cost[s.d]) { cost[s.d] = s.cost; tm[s.d] = s.time; fn[s.d] = s.fun || 0; par[s.d] = -1; H.push(s.cost, s.d); }
    let left = stop ? new Set(stop) : null;
    while (H.n) {
      const d = H.pop();
      if (done[d]) continue; done[d] = 1;
      if (left && left.delete(d) && !left.size) break;
      if (left && o.stopAny && stop.includes(d)) break;
      const n = back ? g.tail(d) : g.head(d), c0 = cost[d], t0 = tm[d];
      for (let i = g.off[n], z = g.off[n + 1]; i < z; i++) {
        const q = back ? g.adj[i] ^ 1 : g.adj[i];
        if (done[q] || ((q & 1) && (g.flg[q >> 1] & F.ONEWAY))) continue;
        const e = q >> 1;
        if (mask && !mask[e]) continue;
        const tc = back ? this.turn(q, d) : this.turn(d, q);
        if (tc === INF) continue;
        const nt = t0 + tc + T[e]; if (nt > maxTime) continue;
        const nc = c0 + tc * o.turnK + W[e];
        if (nc < cost[q]) { cost[q] = nc; tm[q] = nt; fn[q] = fn[d] + T[e] * worth(f[e]); par[q] = d; H.push(nc, q); }
      }
    }
    return { cost, par, tm, fn, back };
  }
  path(tr, d) { const p = [d]; while (tr.par[d] >= 0) { d = tr.par[d]; p.push(d); } return tr.back ? p : p.reverse(); }

  /* nearest usable road to a point. heading (optional) settles which way we're facing */
  snap(lat, lon, o = {}) {
    const g = this.g, kx = Math.cos(lat * RAD) * 111320, ky = 110574;
    let best = null, bs = INF;
    const lim = o.max || 3000;
    for (let e = 0; e < g.M; e++) {
      const c = g.cls[e], fl = g.flg[e];
      if (c === FERRY || (!o.any && (c === 0 || (fl & F.LINK)))) continue;
      const a = g.a[e], dx = (g.lon[a] / 1e6 - lon) * kx, dy = (g.lat[a] / 1e6 - lat) * ky;
      if (Math.abs(dx) > g.len[e] + lim || Math.abs(dy) > g.len[e] + lim) continue;
      if (Math.hypot(dx, dy) - g.len[e] - 5 > Math.min(lim, bs)) continue;
      const p = g.coords(e); let acc = 0, bd = INF, ba = 0, bb = 0, bx = 0, by = 0;
      for (let i = 2; i < p.length; i += 2) {
        const x0 = (p[i - 2] - lon) * kx, y0 = (p[i - 1] - lat) * ky, x1 = (p[i] - lon) * kx, y1 = (p[i + 1] - lat) * ky;
        const ux = x1 - x0, uy = y1 - y0, l2 = ux * ux + uy * uy, r = l2 ? clamp(-(x0 * ux + y0 * uy) / l2, 0, 1) : 0;
        const d = Math.hypot(x0 + ux * r, y0 + uy * r), sl = Math.sqrt(l2);
        if (d < bd) { bd = d; ba = acc + sl * r; bb = bearing(p[i - 1], p[i - 2], p[i + 1], p[i]); bx = lon + (x0 + ux * r) / kx; by = lat + (y0 + uy * r) / ky; }
        acc += sl;
      }
      let s = bd + (c >= 5 ? 0 : 0) + (c <= 1 ? 15 : 0), dir = -1;
      if (o.heading != null) {
        const a1 = Math.abs(norm(bb - o.heading)), oneway = fl & F.ONEWAY;
        dir = a1 <= 90 ? 0 : 1;
        const off = Math.min(a1, oneway ? 999 : 180 - a1);
        s += off > 60 ? 40 : off * .3;
      }
      if (s < bs && bd < lim) { bs = s; best = { e, r: acc ? clamp(ba / acc, 0, 1) : 0, dist: bd, lat: by, lon: bx, dir }; }
    }
    return best;
  }
  startSeeds(s, W, tk) {
    const out = [], e = s.e, T = this.T[e], w = worth(this.f[e]);
    for (const [d, k] of [[2 * e, 1 - s.r], [2 * e + 1, s.r]]) {
      if (!this.ok(d)) continue;
      const wrong = s.dir >= 0 && s.dir !== (d & 1) ? 90 : 0;        // turning around costs something
      out.push({ d, cost: W[e] * k + wrong * tk, time: T * k + wrong, fun: T * k * w });
    }
    return out;
  }
  endSeeds(s, W) {
    const out = [], e = s.e, T = this.T[e], w = worth(this.f[e]);
    for (const [d, k] of [[2 * e, s.r], [2 * e + 1, 1 - s.r]]) if (this.ok(d)) out.push({ d, cost: W[e] * k, time: T * k, fun: T * k * w });
    return out;
  }

  /* total time and fun of a full list of segments. Fun on a road only counts the first time. */
  measure(ds, s, t) {
    const T = this.T, f = this.f, seen = new Set(); let time = 0, fun = 0, dull = 0, rep = 0, bad = 0;
    for (let i = 0; i < ds.length; i++) {
      const e = ds[i] >> 1; let k = 1;
      if (i === 0 && s) k = ds[i] & 1 ? s.r : 1 - s.r;
      if (i === ds.length - 1 && t) k = i === 0 && s ? Math.abs(t.r - s.r) : (ds[i] & 1 ? 1 - t.r : t.r);
      const x = T[e] * k, m = this.av[e]; time += x; if (m > 1) bad += x * (m >= 6 ? 4 : (m - 1) * .5);      // gravel, tolls and so on, when avoiding them
      if (seen.has(e)) { rep += x; dull += x; } else { const v = worth(f[e]); fun += x * v; dull += x * (1 - v); seen.add(e); }
      if (i) { const c = this.turn(ds[i - 1], ds[i]); time += c === INF ? 60 : c; }
    }
    return { time, fun, dull, rep, J: fun - .06 * dull - REP * rep - bad + .1 * Math.min(time, this.fill || 0) };
  }

  /* strings together neighboring high-scoring segments into stretches worth a detour */
  chains(mask, budget, dim, some) {
    const g = this.g, f = this.f, T = this.T, M = g.M;
    const vals = [];
    let tot = 0;
    for (let e = 0; e < M; e++) if (mask[e] && f[e] > .16 && !(g.flg[e] & F.LINK)) { vals.push(e); tot += T[e]; }
    vals.sort((a, b) => f[b] - f[a]);
    // keep the top slice, but enough of it to choose from
    let acc = 0, tau = .16; const want = Math.max(budget * 6, tot * .18);
    for (const e of vals) { acc += T[e]; tau = f[e]; if (acc > want) break; }
    tau = clamp(tau, .16, .45);
    const used = new Uint8Array(M), out = [], maxT = clamp(budget * .45, 240, 1500);
    const grow = (d, room) => {
      const add = [];
      while (room > 0) {
        const n = g.head(d); let bd = -1, bs = 55;
        for (let i = g.off[n]; i < g.off[n + 1]; i++) {
          const q = g.adj[i], e = q >> 1;
          if (used[e] || (q ^ d) === 1 || !mask[e] || !this.ok(q) || f[e] < tau * .75 || (g.flg[e] & (F.LINK | F.ROUNDABOUT))) continue;
          const a = Math.abs(norm(g.hs[q] - g.arrive(d))) - (g.lab[e] === g.lab[d >> 1] ? 25 : 0);
          if (a < bs && this.turn(d, q) < INF) { bs = a; bd = q; }
        }
        if (bd < 0) break;
        used[bd >> 1] = 1; add.push(bd); room -= T[bd >> 1]; d = bd;
      }
      return add;
    };
    for (const e of vals) {
      if (f[e] < tau) break;
      if (used[e]) continue; used[e] = 1;
      const fw = grow(2 * e, maxT / 2 - T[e] / 2);
      const two = !(g.flg[e] & F.ONEWAY);
      const bw = two ? grow(2 * e + 1, maxT / 2 - T[e] / 2) : [];
      const ds = bw.reverse().map(d => d ^ 1).filter(d => this.ok(d)).concat([2 * e], fw);
      let ok = true; for (let i = 1; i < ds.length; i++) if (g.head(ds[i - 1]) !== g.tail(ds[i])) ok = false;
      if (!ok) { ds.length = 0; ds.push(2 * e, ...fw); }
      let t = 0, v = 0, l = 0; const cum = [];
      for (let i = 0; i < ds.length; i++) {
        const q = ds[i] >> 1; if (i) t += Math.min(60, this.turn(ds[i - 1], ds[i]));
        t += T[q]; v += T[q] * worth(f[q]) * (dim && dim.has(q) ? .15 : 1); l += g.len[q]; cum.push(t);
      }
      if (v < Math.min(75, budget * .05) || l < 800) continue;
      out.push({ ds, t, v, l });
      if (ds.every(d => !(g.flg[d >> 1] & F.ONEWAY))) out.push({ ds: ds.map(d => d ^ 1).reverse(), t, v, l });
    }
    out.sort((a, b) => b.v - a.v);
    return out.slice(0, some ? 450 : 900);
  }

  /* ---- main entry. A, B are snap() results; B null means a loop. extra in seconds
     (for a loop it is the whole trip length). */
  plan(A, B, extra, o = {}) {
    let best = null; const prog = o.progress || (() => {}), T = LW.TUNE;
    // A bigger allowance changes which stretches the search tries first, and that alone can land it on a worse trip.
    // So plan a shorter one first, then see whether adding to it beats starting over with the full allowance.
    const steps = B ? (extra > 900 ? T.steps : [[1, 2]]) : T.loops, share = { extra }, t0 = Date.now();
    this.fill = B ? 0 : extra * .9;                                   // on a loop, using the time you asked for is worth a little too
    steps.forEach(([k, starts], i) => {
      const r = this.plan_(A, B, extra * k, { ...o, share, starts, until: t0 + T.patience, from: best, progress: f => prog((i + f) / steps.length) });
      if (r && (!best || r.m.J >= best.m.J)) best = r;
    });
    if (best) { if (best.polish) { const c = best.polish(); best.ds = c.ds; best.m = c.m; } best.extra = extra; }
    return best;
  }
  plan_(A, B, extra, o = {}) {
    const loop = !B; if (loop) B = A;
    const tk = 1, W0 = this.weights(0), g = this.g, prog = o.progress || (() => {});
    const share = o.share || {};
    let direct = share.direct || null, T0 = 0;
    if (!loop && !direct) {
      if (A.e === B.e) {
        const d = B.r >= A.r ? 2 * A.e : 2 * A.e + 1;
        if (this.ok(d)) direct = [d];
      }
      const F0 = this.tree(this.startSeeds(A, W0, tk), W0, false, { turnK: tk, stop: this.endSeeds(B, W0).map(s => s.d) });
      const p = this.bestEnd(F0, B, W0);
      if (p && (!direct || p.cost < this.measure(direct, A, B).time)) direct = p.ds;
      if (!direct) return null;
      share.direct = direct;
    }
    if (!loop) T0 = this.measure(direct, A, B).time;
    const base = { ds: direct, m: direct && this.measure(direct, A, B) };
    if (extra <= 30 && !loop) return { ds: direct, m: base.m, direct: base, extra: 0, chains: [] };
    prog(.2);
    const Tmax = loop ? extra * 1.04 : T0 + extra * 1.02;
    // everything that can be reached and still make it on time
    // (searched once at the full allowance, which covers the shorter steps too)
    const far = Math.max(Tmax, share.extra ? (loop ? share.extra * 1.04 : T0 + share.extra * 1.02) : 0);
    const TF = share.TF = share.TF || this.tree(this.startSeeds(A, W0, tk), W0, false, { turnK: tk, maxTime: far });
    const TB = share.TB = share.TB || this.tree(this.endSeeds(B, W0), W0, true, { turnK: tk, maxTime: far });
    const mask = new Uint8Array(g.M); let reach = 0;
    for (let e = 0; e < g.M; e++) {
      const x = Math.min(TF.tm[2 * e] + TB.tm[2 * e] || INF, TF.tm[2 * e + 1] + TB.tm[2 * e + 1] || INF);
      if ((TF.cost[2 * e] < INF && TB.cost[2 * e] < INF && TF.tm[2 * e] + TB.tm[2 * e] - this.T[e] <= Tmax) ||
          (TF.cost[2 * e + 1] < INF && TB.cost[2 * e + 1] < INF && TF.tm[2 * e + 1] + TB.tm[2 * e + 1] - this.T[e] <= Tmax)) { mask[e] = 1; reach++; }
    }
    prog(.35);
    const dim = o.dim || null;
    // how strongly to dodge dull roads between the good parts
    let best = loop ? null : { ds: direct, m: base.m }, mu = 1.5, Fm = null, W = null;
    if (!loop) {
      for (const k of [1.5, 4, 10]) {
        const w = this.weights(k, dim), tr = this.tree(this.startSeeds(A, w, tk), w, false, { turnK: tk, maxTime: Tmax, mask });
        const p = this.bestEnd(tr, B, w); if (!p) break;
        const m = this.measure(p.ds, A, B);
        if (m.time > Tmax) break;
        if (!W || m.J >= best.m.J) { mu = k; Fm = tr; W = w; if (m.J > best.m.J) best = { ds: p.ds, m }; }
        prog(.35 + .05 * k / 4);
      }
      if (!W) { W = this.weights(1, dim); Fm = this.tree(this.startSeeds(A, W, tk), W, false, { turnK: tk, maxTime: Tmax, mask }); }
    } else { W = this.weights(3, dim); Fm = this.tree(this.startSeeds(A, W, tk), W, false, { turnK: tk, maxTime: Tmax, mask }); }
    const Bm = this.tree(this.endSeeds(B, W), W, true, { turnK: tk, maxTime: Tmax, mask });
    const room = loop ? extra : extra + T0 * .3, pool = this.chains(mask, room, dim);
    for (const k of LW.TUNE.cuts) pool.push(...this.chains(mask, room * k, dim, true));      // the same roads in shorter pieces, for tighter fits
    prog(.55);
    // Threading in stretches one at a time depends on which goes in first, so try a few openers and keep the best trip.
    // Alternating between a wide look and a short one finds different kinds of trips: one big far road, or several near ones.
    let tries = 0; const base0 = best, openers = [], starts = o.starts || 1; let champ = null;
    // searches into the start of a stretch, and out of its end
    const into = (d, lim) => this.tree([{ d, cost: W[d >> 1], time: this.T[d >> 1], fun: this.T[d >> 1] * worth(this.f[d >> 1]) }], W, true, { turnK: tk, maxTime: Math.min(Tmax, lim), mask });
    const outOf = (d, lim) => this.tree([{ d, cost: W[d >> 1], time: this.T[d >> 1], fun: this.T[d >> 1] * worth(this.f[d >> 1]) }], W, false, { turnK: tk, maxTime: Math.min(Tmax, lim), mask });
    const grow = from => {
    let best = base0;
    // the trip as a list of legs; each leg knows the searches out of its start and into its end
    let legs = [{ F: Fm, B: Bm, ds: best ? best.ds : null, first: true, last: true }];
    let cur = best, inserted = [];
    if (from) {
      const rm = Tmax - from.m.time + 1800; cur = { ds: from.ds, m: from.m }; inserted = from.chains.slice();
      legs = from.legs.map((l, i, L) => ({ ...l, F: i ? outOf(L[i - 1].chain[L[i - 1].chain.length - 1], this.legTime(l).t + rm) : Fm, B: l.chain ? into(l.chain[0], this.legTime(l).t + rm) : Bm }));
    }
    const join = ls => { const out = []; for (const l of ls) { if (l.ds) out.push(...l.ds); if (l.chain) out.push(...l.chain); } return out; };
    for (let round = from ? 1 : 0; round < 7 && legs.length < 9; round++) {
      const cand = [], have = new Set(cur ? cur.ds.map(d => d >> 1) : []);
      const curT = cur ? cur.m.time : 0, room = Tmax - curT;
      if (room < 60) break;
      legs.forEach((leg, li) => {
        const lm = leg.ds ? this.legTime(leg) : { t: 0, v: 0 };
        for (const c of pool) {
          const c0 = c.ds[0], ck = c.ds[c.ds.length - 1];
          if (!(leg.F.cost[c0] < INF) || !(leg.B.cost[ck] < INF)) continue;
          const t = leg.F.tm[c0] + c.t - this.T[c0 >> 1] + leg.B.tm[ck] - this.T[ck >> 1];
          const dt = t - lm.t; if (dt > room) continue;
          if (have.has(c.ds[c.ds.length >> 1] >> 1)) continue;
          const v = leg.F.fn[c0] + leg.B.fn[ck] + c.v - (dim ? 0 : this.T[c0 >> 1] * worth(this.f[c0 >> 1]) + this.T[ck >> 1] * worth(this.f[ck >> 1]));
          let dv = v - lm.v; if (dv < 45) continue;
          if (loop && round === 0 && o.toward != null) {
            const n = g.head(c.ds[c.ds.length >> 1]);
            dv *= .15 + .85 * Math.max(0, Math.cos(norm(bearing(A.lat, A.lon, g.lat[n] / 1e6, g.lon[n] / 1e6) - o.toward) * RAD)) ** 1.5;
          }
          const ratio = dt <= 0 ? 3 : dv / dt;
          if (ratio < (loop ? .08 : .2)) continue;
          cand.push({ li, c, s: dv * Math.pow(Math.min(3, ratio), .4) });
        }
      });
      if (!cand.length) break;
      cand.sort((a, b) => b.s - a.s);
      let pick = null, left = round ? LW.TUNE.evals : LW.TUNE.first[tries++ % LW.TUNE.first.length]; const evals = [], spot = new Map();
      for (const { li, c } of cand) {
        // the top of the list is often one far road cut a dozen ways, so only a few from any one place
        const mid = g.head(c.ds[c.ds.length >> 1]), at = Math.round(g.lat[mid] / 8e4) * 1e4 + Math.round(g.lon[mid] / 9e4), had = spot.get(at) || 0;
        if (had >= LW.TUNE.same) continue; spot.set(at, had + 1); if (left-- <= 0) break;
        const leg = legs[li], c0 = c.ds[0], ck = c.ds[c.ds.length - 1];
        const p1 = this.path(leg.F, c0); p1.pop(); const p2 = this.path(leg.B, ck); p2.shift();
        if (!leg.first) p1.shift(); if (!leg.last) p2.pop();
        const nl = legs.slice(); nl.splice(li, 1, { ...leg, ds: p1, chain: c.ds, last: false, c }, { ...leg, ds: p2, first: false });
        const ds = join(nl), m = this.measure(ds, A, B);
        if (m.time > Tmax) continue;
        const bias = loop && round === 0 && o.toward != null ? this.lean(ds, A, o.toward) : 1;
        evals.push({ J: m.J * bias, ds, m, nl, li, c });
      }
      evals.sort((a, b) => b.J - a.J);
      if (round === 0) { pick = evals.find(v => !openers.some(s => s.has(v.c.ds[v.c.ds.length >> 1] >> 1))); if (pick) openers.push(new Set(pick.ds.map(d => d >> 1))); }
      else pick = evals[0];
      if (!pick || (cur && pick.m.J <= cur.m.J + 20)) break;
      const c = pick.c, c0 = c.ds[0], ck = c.ds[c.ds.length - 1];
      legs = pick.nl; cur = { ds: pick.ds, m: pick.m }; inserted.push(c);
      const rm = Tmax - cur.m.time + 1800;
      legs[pick.li].B = into(c0, this.legTime(legs[pick.li]).t + rm); legs[pick.li + 1].F = outOf(ck, this.legTime(legs[pick.li + 1]).t + rm);
    }
    if (!cur) return null;
    // tidy up: if two legs share a road, look for a different way for one of them
    for (let i = 0; i < legs.length && legs.length > 1; i++) {
      const others = new Set(); legs.forEach((l, j) => { if (j !== i && l.ds) for (const d of l.ds) others.add(d >> 1); if (l.chain) for (const d of l.chain) others.add(d >> 1); });
      if (!legs[i].ds || !legs[i].ds.some(d => others.has(d >> 1))) continue;
      const W2 = W.slice(); for (const e of others) W2[e] *= 4;
      const pv = i ? legs[i - 1].chain : null, nx = legs[i].chain;
      const seeds = pv ? [{ d: pv[pv.length - 1], cost: 0, time: 0 }] : this.startSeeds(A, W2, tk);
      const stop = nx ? [nx[0]] : this.endSeeds(B, W2).map(s => s.d);
      const tr = this.tree(seeds, W2, false, { turnK: tk, maxTime: Tmax, mask, stop });
      let p;
      if (nx) { if (!(tr.cost[nx[0]] < INF)) continue; p = this.path(tr, nx[0]); p.pop(); } else { const b = this.bestEnd(tr, B, W2); if (!b) continue; p = b.ds; }
      if (pv) p.shift();
      const nl = legs.slice(); nl[i] = { ...legs[i], ds: p };
      const ds = join(nl), m = this.measure(ds, A, B);
      if (m.time <= Tmax && m.J > cur.m.J) { cur = { ds, m }; legs = nl; }
    }
    return { cur, inserted, legs, polish: () => {
      const base = LW.TUNE.mus.map(k => this.weights(k, dim));
      // polish: with everything else settled, is there a better way between two of the good stretches?
      for (let pass = 0; pass < LW.TUNE.polish; pass++) {
        let gained = false;
        for (let i = 0; i < legs.length && legs.length > 1; i++) {
          if (!legs[i].ds) continue; const others = new Set(); legs.forEach((l, j) => { if (j !== i && l.ds) for (const d of l.ds) others.add(d >> 1); if (l.chain) for (const d of l.chain) others.add(d >> 1); });
          const pv = i ? legs[i - 1].chain : null, nx = legs[i].chain; let top = null;
          for (const w of base) {
            const W2 = w.slice(); for (const e of others) W2[e] *= 6;
            const seeds = pv ? [{ d: pv[pv.length - 1], cost: 0, time: 0 }] : this.startSeeds(A, W2, tk), stop = nx ? [nx[0]] : this.endSeeds(B, W2).map(s => s.d);
            const tr = this.tree(seeds, W2, false, { turnK: tk, maxTime: this.legTime(legs[i]).t + Math.max(300, Tmax - cur.m.time), mask, stop });
            let p; if (nx) { if (!(tr.cost[nx[0]] < INF)) continue; p = this.path(tr, nx[0]); p.pop(); } else { const b = this.bestEnd(tr, B, W2); if (!b) continue; p = b.ds; }
            if (pv) p.shift(); const nl = legs.slice(); nl[i] = { ...legs[i], ds: p };
            const ds = join(nl), m = this.measure(ds, A, B); if (m.time <= Tmax && m.J > (top ? top.m.J : cur.m.J + 5)) top = { ds, m, nl };
          }
          if (top) { cur = { ds: top.ds, m: top.m }; legs = top.nl; gained = true; }
        }
        if (!gained) break;
      }
      return cur; } };
    };
    if (o.from && o.from.legs && o.from.legs.length > 1) { const t = grow(o.from); if (t) champ = t; }
    for (let k = 0; k < starts && !(champ && o.until && Date.now() > o.until); k++) { const n = openers.length, t = grow(); if (t && (!champ || t.cur.m.J > champ.cur.m.J)) champ = t; prog(.6 + .35 * (k + 1) / starts); if (openers.length === n) break; }
    if (!champ) return null;
    prog(.96);
    return { ds: champ.cur.ds, m: champ.cur.m, direct: base, extra, chains: champ.inserted, legs: champ.legs, reach, polish: champ.polish };
  }
  lean(ds, A, toward) {
    const g = this.g; let x = 0, y = 0;
    for (const d of ds) { const n = g.head(d), l = g.len[d >> 1]; x += (g.lon[n] / 1e6 - A.lon) * l; y += (g.lat[n] / 1e6 - A.lat) * l; }
    return .3 + .7 * Math.max(0, Math.cos(norm(bearing(0, 0, y, x * Math.cos(A.lat * RAD)) - toward) * RAD));
  }
  legTime(leg) {
    let t = 0, v = 0; const ds = leg.ds;
    for (let i = 0; i < ds.length; i++) { const e = ds[i] >> 1; t += this.T[e]; v += this.T[e] * worth(this.f[e]); if (i) t += Math.min(60, this.turn(ds[i - 1], ds[i])); }
    if (leg.chain) { /* the chain itself is accounted for by the leg after it */ }
    return { t, v };
  }
  bestEnd(tr, B, W) {
    let b = null;
    for (const s of this.endSeeds(B, W)) {
      const c = tr.cost[s.d] - W[s.d >> 1] + s.cost;
      if (c < (b ? b.cost : INF)) b = { cost: c, d: s.d };
    }
    return b && { cost: b.cost, ds: this.path(tr, b.d) };
  }

  /* missed a turn: get back onto the planned trip at whatever point ahead costs the least,
     where skipping a good stretch counts against it */
  rejoin(A, ds, from, B, maxTime = 1500) {
    const W = this.weights(.5), tr = this.tree(this.startSeeds(A, W, 1), W, false, { turnK: 1, maxTime });
    let skipped = 0, best = null;
    for (let i = from; i < ds.length; i++) {
      const d = ds[i], e = d >> 1;
      if (tr.cost[d] < INF) {
        const s = tr.tm[d] + skipped * 1.6;
        if (!best || s < best.s) best = { s, i, d };
      }
      skipped += this.T[e] * worth(this.f[e]);
      if (best && skipped * 1.6 > best.s) break;
    }
    if (!best) return null;
    const out = this.path(tr, best.d).concat(ds.slice(best.i + 1));
    if (out.length === 1 && (out[0] & 1 ? A.r < B.r : A.r > B.r)) return null;      // already past the finish
    return { ds: out, m: this.measure(out, A, B), chains: [] };
  }

  /* ---------------------------------------------- turning segments into a trip */
  label(e) { const l = this.g.labels[this.g.lab[e]]; return l; }
  finish(res, A, B) {
    const g = this.g, ds = res.ds, xy = [], off = [], T = this.T, f = this.f;
    // geometry, trimmed to the exact start and finish
    const push = (lon, lat) => { const n = xy.length; if (!n || Math.abs(xy[n - 2] - lon) > 1e-7 || Math.abs(xy[n - 1] - lat) > 1e-7) xy.push(lon, lat); };
    ds.forEach((d, i) => {
      let c = g.coords(d >> 1);
      if (d & 1) { const r = []; for (let k = c.length - 2; k >= 0; k -= 2) r.push(c[k], c[k + 1]); c = r; }
      let a = 0, b = 1;
      if (i === 0) a = d & 1 ? 1 - A.r : A.r;
      if (i === ds.length - 1) b = d & 1 ? 1 - B.r : B.r;
      if (a > 0 || b < 1) c = slice(c, Math.min(a, b), Math.max(a, b));
      off.push(xy.length ? xy.length / 2 - 1 : 0);
      for (let k = 0; k < c.length; k += 2) push(c[k], c[k + 1]);
    });
    if (xy.length === 2) xy.push(xy[0], xy[1]);
    const n = xy.length / 2, cum = new Float64Array(n), tcum = new Float64Array(n);
    for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + hav(xy[2 * i - 1], xy[2 * i - 2], xy[2 * i + 1], xy[2 * i]);
    off.push(n - 1);
    const segs = []; let t = 0, funM = 0, funS = 0, up = 0, gravel = 0, unk = 0, toll = false, seen = new Set(), byName = new Map();
    ds.forEach((d, i) => {
      const e = d >> 1, a = off[i], b = Math.max(a, off[i + 1]), L = cum[b] - cum[a], full = g.len[e] || 1;
      if (i) { const c = this.turn(ds[i - 1], d); t += c === INF ? 60 : c; }
      const te = T[e] * Math.min(1, L / full);
      for (let k = a + 1; k <= b; k++) tcum[k] = t + te * (L ? (cum[k] - cum[a]) / L : 1);
      t += te;
      const first = !seen.has(e); seen.add(e);
      if (f[e] >= .4 && first) { funM += L; funS += te; const lb = this.label(e), nm = lb.ref || lb.name; if (nm) { const q = byName.get(nm) || { name: nm, alt: lb.ref && lb.name !== lb.ref ? lb.name : '', m: 0, f: 0 }; q.m += L; q.f += L * f[e]; byName.set(nm, q); } }
      if (g.flg[e] & F.UNPAVED) gravel += L; else if ((g.flg[e] & F.SURFUNK) && g.cls[e] >= 5) unk += L;
      if (g.flg[e] & F.TOLL) toll = true;
      up += (d & 1 ? g.dn[e] : g.up[e]) * Math.min(1, L / full);
      segs.push({ e, d, a, b, f: Math.round(f[e] * 100) / 100, mph: g.mph[e], posted: !!(g.flg[e] & F.POSTED), cls: g.cls[e] });
    });
    const ele = [];
    ds.forEach((d, i) => {
      const s0 = i ? 0 : d & 1 ? 1 - A.r : A.r, s1 = i < ds.length - 1 ? 1 : d & 1 ? 1 - B.r : B.r, h = g.heights(d), c0 = cum[off[i]], L = cum[Math.max(off[i], off[i + 1])] - c0;
      const at = f => { let j = 1; while (j < h.length - 1 && h[j][0] < f) j++; const w = h[j][0] - h[j - 1][0]; return h[j - 1][1] + (w ? (f - h[j - 1][0]) / w : 0) * (h[j][1] - h[j - 1][1]); };
      ele.push([c0, at(s0)]); for (const [f, z] of h) if (f > s0 && f < s1) ele.push([c0 + L * (f - s0) / (s1 - s0), z]); if (i === ds.length - 1) ele.push([c0 + L, at(s1)]);
    });
    const route = {
      xy: Float64Array.from(xy), cum, tcum, ds: Int32Array.from(ds), segs, meters: cum[n - 1], seconds: t,
      directSeconds: res.direct && res.direct.m ? res.direct.m.time : null, funMeters: funM, funSeconds: funS, climb: up, gravel, unknownSurface: unk, toll,
      best: [...byName.values()].filter(q => q.m > 1200).sort((a, b) => b.f - a.f).slice(0, 5), ele,
    };
    route.steps = this.steps(ds, off, cum, B);
    route.bends = bends(route, route.steps); route.stops = this.stops(ds, off, cum, A, B); route.score = res.m ? res.m.J : 0; if (g.hz.length) route.climb = LW.climb(ele.map(e => e[1]));
    return route;
  }

  /* What could make you slow or stop: mapped lights, signs, rail crossings and cattle guards, plus junctions where your
     road runs into a bigger one with nothing mapped. Those are marked 'likely', since most of them do have a stop sign. */
  stops(ds, off, cum, A, B) {
    const g = this.g, KIND = ['', 'signal', 'stop', 'yield', 'rail', 'cattle', 'allway'], out = [], Z = ds.length;
    const add = (at, kind, road) => { if (at > 15) out.push({ at, kind, road: road || '' }); };
    const name = d => { const l = this.label(d >> 1); return l.ref || l.name || ''; };
    for (let i = 0; i < Z; i++) {
      const d = ds[i], e = d >> 1, full = g.len[e] || 1, c0 = cum[off[i]], L = cum[Math.max(off[i], off[i + 1])] - c0;
      const s0 = i ? 0 : (d & 1 ? 1 - A.r : A.r), s1 = i < Z - 1 ? 1 : d & 1 ? 1 - B.r : B.r;
      for (const c of g.ctl.get(e) || []) {
        if (!(c.dir & (d & 1 ? 2 : 1))) continue; const f = Math.min(1, (d & 1 ? full - c.at : c.at) / full); if (f < s0 || f > s1) continue;
        add(c0 + L * (f - s0) / Math.max(1e-6, s1 - s0), KIND[c.kind]);
      }
      if (i === Z - 1) break;
      const q = ds[i + 1], n = g.head(d), nf = g.nf[n], at = c0 + L; if ((d ^ q) === 1 || g.cls[e] === FERRY) continue;
      if (nf & 1) add(at, 'signal'); if (nf & 8) add(at, 'rail'); if (nf & 16) add(at, 'cattle');
      if (g.deg(n) < 3 || (nf & 1) || ((g.flg[e] | g.flg[q >> 1]) & (F.LINK | F.ROUNDABOUT)) || g.cls[e] <= 1) continue;
      // who has to give way here? the smaller road, or the one that ends
      const c1 = g.cls[e], back = d ^ 1; let big = 99, bigs = [], ahead = false, cross = 99; const dir = g.arrive(d);
      for (let k = g.off[n]; k < g.off[n + 1]; k++) {
        const z = g.adj[k]; if (z === back || (g.flg[z >> 1] & (F.LINK | F.ROUNDABOUT)) || g.cls[z >> 1] === FERRY) continue; const c = g.cls[z >> 1];
        if (Math.abs(norm(g.hs[z] - dir)) < 40 && c <= c1) ahead = true; else if (c < cross) cross = c;
        if (c < big) { big = c; bigs = [z]; } else if (c === big) bigs.push(z);
      }
      const through = bigs.length >= 2 && bigs.some((x, j) => bigs.some((y, k) => k > j && Math.abs(Math.abs(norm(g.hs[x] - g.hs[y])) - 180) < 45)), minor = through && (big < c1 || (big === c1 && !ahead));
      if (nf & 4) add(at, 'allway'); else if ((nf & 2) && (minor || !ahead)) add(at, 'stop', minor ? name(bigs[0]) : ''); else if ((nf & 2) && cross <= c1) add(at, 'likely'); else if ((nf & 32) && minor) add(at, 'yield');
      else if (minor && big <= 4 && g.mph[e] >= 40) add(at, 'likely', name(bigs[0]));
    }
    out.sort((a, b) => a.at - b.at);
    // one warning per place: a junction can have several poles, and a light beats a sign beats a guess
    const rank = { signal: 0, allway: 1, stop: 1, rail: 1, yield: 2, cattle: 3, likely: 4 }, keep = [];
    for (const o of out) {
      const p = keep[keep.length - 1], same = p && o.at - p.at < (o.kind === 'likely' || p.kind === 'likely' ? 130 : p.kind === o.kind ? 70 : 35) && !((o.kind === 'rail' || p.kind === 'rail') && o.kind !== p.kind);
      if (!same) { keep.push(o); continue; } if (rank[o.kind] < rank[p.kind]) { o.at = p.kind === 'likely' ? o.at : p.at; keep[keep.length - 1] = o; } else if (!p.road) p.road = o.road;
    }
    return keep;
  }

  steps(ds, off, cum, B) {
    const g = this.g, out = [];
    const same = (e1, e2) => {
      const a = this.label(e1), b = this.label(e2);
      if (a.ref && b.ref) return a.ref === b.ref || a.ref.split(' / ').some(r => b.ref.split(' / ').includes(r));
      return a.name === b.name && a.name !== '' || (!a.name && !b.name && !a.ref && !b.ref);
    };
    const road = e => { const l = this.label(e); return l.ref || l.name || ''; };
    const e0 = ds[0] >> 1, h = g.hs[ds[0]];
    out.push({ at: 0, i: 0, type: 'start', road: road(e0), text: `Head ${['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'][Math.round(h / 45) % 8]}${road(e0) ? ' on ' + road(e0) : ''}` });
    for (let i = 1; i < ds.length; i++) {
      const d1 = ds[i - 1]; let d2 = ds[i], e1 = d1 >> 1, e2 = d2 >> 1, at = cum[off[i]], idx = off[i];
      const n = g.tail(d2), f1 = g.flg[e1], f2 = g.flg[e2];
      if ((d1 ^ d2) === 1) { out.push({ at, i: idx, type: 'uturn', road: road(e2), text: 'Make a U-turn' }); continue; }
      if (g.cls[e2] === FERRY && g.cls[e1] !== FERRY) { out.push({ at, i: idx, type: 'ferry', road: road(e2), text: 'Take the ferry' }); continue; }
      // roundabout: count the exits we pass, give one instruction
      if ((f2 & F.ROUNDABOUT) && !(f1 & F.ROUNDABOUT)) {
        let ex = 0, j = i;
        while (j < ds.length && (g.flg[ds[j] >> 1] & F.ROUNDABOUT)) {
          const m = g.head(ds[j]);
          for (let q = g.off[m]; q < g.off[m + 1]; q++) { const z = g.adj[q]; if (!(g.flg[z >> 1] & F.ROUNDABOUT) && this.ok(z)) { ex++; break; } }
          j++;
        }
        if (j < ds.length) {
          const r = road(ds[j] >> 1), a = norm(g.hs[ds[j]] - g.arrive(d1));
          out.push({ at, i: idx, type: 'roundabout', exit: ex || 1, angle: a, road: r, text: `At the roundabout, take the ${ord(ex || 1)} exit${r ? ' onto ' + r : ''}` });
        }
        i = j; continue;
      }
      if (f1 & F.ROUNDABOUT) continue;
      if (g.deg(n) < 3) continue;
      let a = norm(g.hs[d2] - g.arrive(d1)), j = i;
      // crossing a divided road shows up as two half turns a few yards apart; say it once
      while (j + 1 < ds.length && g.len[ds[j] >> 1] < 32 && !(g.flg[ds[j + 1] >> 1] & (F.ROUNDABOUT | F.LINK)) && (ds[j] ^ ds[j + 1]) !== 1) {
        const a2 = norm(g.hs[ds[j + 1]] - g.arrive(ds[j])), bend = norm(g.arrive(ds[j]) - g.hs[ds[j]]);
        if (Math.abs(a2) < 25 && Math.abs(a) < 25) break;
        a = norm(a + a2 + bend); j++;
      }
      if (j > i) { i = j; d2 = ds[j]; e2 = d2 >> 1; }
      const x = Math.abs(a), F2 = g.flg[e2], r = road(e2), on = r ? ' onto ' + r : '', keepName = same(e1, e2);
      // other plausible ways to go at this junction
      let rival = false, straighter = false;
      for (let q = g.off[n]; q < g.off[n + 1]; q++) {
        const z = g.adj[q]; if (z === ds[i] || z === (d1 ^ 1) || (z >> 1) === (d2 >> 1) || !this.ok(z)) continue;
        const b = norm(g.hs[z] - g.arrive(d1)), cz = g.cls[z >> 1];
        if (Math.abs(b) < 45 && cz <= Math.max(g.cls[e1], g.cls[e2]) + 1) { rival = true; if (Math.abs(b) < x - 8) straighter = true; }
      }
      const side = a < 0 ? 'left' : 'right';
      if ((F2 & F.LINK) && !(f1 & F.LINK)) {
        if (x < 60 || g.cls[e1] <= 1) { const nm = this.label(e2).name; out.push({ at, i: idx, type: 'ramp-' + side, angle: a, road: nm || r, text: `Take the ramp on the ${side}${nm ? (/^toward /.test(nm) ? ' ' : ' onto ') + nm : ''}` }); continue; }
      } else if (!(F2 & F.LINK) && (f1 & F.LINK) && x < 40) {
        out.push({ at, i: idx, type: 'merge', angle: a, road: r, text: `Merge${on}` }); continue;
      } else if ((F2 & F.LINK) && (f1 & F.LINK)) {
        if (rival) { const nm = this.label(e2).name; out.push({ at, i: idx, type: 'keep-' + side, angle: a, road: nm, text: `Keep ${rivalSide(this, n, d1, d2)}${nm ? (/^toward /.test(nm) ? ' ' : ' onto ') + nm : ''}` }); }
        continue;
      }
      if (x < 28) {
        if (rival && (straighter || !keepName) && !(keepName && g.cls[e2] <= g.cls[e1])) out.push({ at, i: idx, type: 'keep-' + rivalSide(this, n, d1, d2), angle: a, road: r, text: `Keep ${rivalSide(this, n, d1, d2)}${on}` });
        else if (!keepName && r && road(e1)) out.push({ at, i: idx, type: 'continue', angle: a, road: r, text: `Continue${on}`, soft: true });
        continue;
      }
      if (keepName && x < 50 && !straighter) continue;
      const kind = x < 50 ? 'slight-' : x < 125 ? '' : 'sharp-';
      out.push({ at, i: idx, type: kind + side, angle: a, road: r, text: (kind === 'slight-' ? `Bear ${side}` : kind ? `Take a sharp ${side}` : `Turn ${side}`) + (keepName && r ? ' to stay on ' + r : on) });
    }
    const last = cum[off[ds.length]];
    out.push({ at: last, i: off[ds.length], type: 'arrive', road: '', text: 'Arrive at your destination' });
    if (out.length > 2 && out[1].at < 8) { out[0].road = out[1].road; out[0].text = out[0].text.replace(/( on .*)?$/, out[1].road ? ' on ' + out[1].road : ''); out.splice(1, 1); }
    // drop "continue onto" notes that come right on top of a real turn
    return out.filter((s, i) => !s.soft || ((!out[i + 1] || out[i + 1].at - s.at > 250) && s.at - out[i - 1].at > 150));
  }
}
LW.Planner = Planner;

/* Which roads did a track follow? x, y are its points, D the distance to each. Weighs how close and how well lined up
   each road is against how neatly one road leads into the next, over the whole track at once. */
LW.trace = function (g, x, y, D) {
  const n = x.length, KY = 110574, K = Math.cos(y[0] * RAD) * 111320, CELL = 160, cell = (X, Y) => Math.floor(X * K / CELL) * 4194304 + Math.floor(Y * KY / CELL);
  const near = new Map(); for (let i = 0; i < n; i++) { const c = cell(x[i], y[i]); if (!near.has(c)) near.set(c, []); }
  const line = new Map();
  for (let e = 0; e < g.M; e++) {
    if (g.cls[e] === FERRY) continue; let c = null, last = null; const lo = Math.min(g.lon[g.a[e]], g.lon[g.b[e]]) / 1e6;
    if (lo * K > Math.max(x[0], x[n - 1]) * K + 9e5) continue;
    c = g.coords(e); const seen = new Set();
    for (let i = 0; i < c.length - 2; i += 2) {
      const L = Math.hypot((c[i + 2] - c[i]) * K, (c[i + 3] - c[i + 1]) * KY), m = Math.max(1, Math.ceil(L / 80));
      for (let k = 0; k <= m; k++) { const X = c[i] + (c[i + 2] - c[i]) * k / m, Y = c[i + 1] + (c[i + 3] - c[i + 1]) * k / m; for (let dx = -45; dx <= 45; dx += 45) for (let dy = -45; dy <= 45; dy += 45) { const q = cell(X + dx / K, Y + dy / KY); if (q === last && !dx && !dy) continue; if (near.has(q) && !seen.has(q)) { seen.add(q); near.get(q).push(e); } } }
    }
    if (seen.size) line.set(e, c);
  }
  const head = i => { let a = i, b = i; while (a > 0 && D[i] - D[a] < 14) a--; while (b < n - 1 && D[b] - D[i] < 14) b++; return bearing(y[a], x[a], y[b], x[b]); };
  const cand = i => {
    const o = [], h = head(i);
    for (const e of near.get(cell(x[i], y[i]))) {
      const c = line.get(e); let best = 1e9, at = 0, acc = 0, hd = 0;
      for (let k = 0; k < c.length - 2; k += 2) { const ax = (c[k] - x[i]) * K, ay = (c[k + 1] - y[i]) * KY, ux = (c[k + 2] - c[k]) * K, uy = (c[k + 3] - c[k + 1]) * KY, l2 = ux * ux + uy * uy, t = l2 ? clamp(-(ax * ux + ay * uy) / l2, 0, 1) : 0, d = Math.hypot(ax + ux * t, ay + uy * t), L = Math.sqrt(l2); if (d < best) { best = d; at = acc + L * t; hd = Math.atan2(ux, uy) / RAD; } acc += L; }
      if (best > 38) continue; const off = Math.abs(norm(hd - h)), back = off > 90, a = back ? 180 - off : off, wrong = back && (g.flg[e] & F.ONEWAY);
      o.push({ d: 2 * e + (back ? 1 : 0), r: acc ? clamp((back ? acc - at : at) / acc, 0, 1) : 0, c: (best / 9) ** 2 * .5 + (a > 25 ? (a - 25) / 14 : 0) + (wrong ? 5 : 0) + (g.cls[e] >= 6 ? .2 : 0) });
    }
    o.sort((p, q) => p.c - q.c); return o.slice(0, 7);
  };
  // short hops from the end of one road to the start of another
  const hop = (d, q, room) => {
    const t = g.tail(q); let s = g.head(d); if (s === t) return []; let front = [[s, [], 0]]; const seen = new Set([s]);
    for (let k = 0; k < 5; k++) { const next = []; for (const [p, via, L] of front) for (let i = g.off[p]; i < g.off[p + 1]; i++) { const z = g.adj[i], h = g.head(z), l = L + g.len[z >> 1]; if (l > room || seen.has(h) || (z & 1 && g.flg[z >> 1] & F.ONEWAY)) continue; if (h === t) return [...via, z]; seen.add(h); next.push([h, [...via, z], l]); } front = next; if (!front.length) break; }
    return null;
  };
  let prev = [], cost = []; const back = [];
  for (let i = 0; i < n; i++) {
    const c = cand(i), nc = [], bk = []; if (!c.length) { back.push({ c: [], bk: [] }); continue; }
    const step = prev.i === undefined ? 0 : D[i] - D[prev.i], known = new Map();
    for (const q of c) {
      let b = 0, from = -1, via = null;
      if (prev.length) { b = 1e9; prev.forEach((p, j) => {
        let t = 0, v = null;
        if (p.d === q.d) t = q.r < p.r - .02 ? .8 : 0; else if (p.d === (q.d ^ 1)) t = 5;
        else { const k = p.d * 4294967 + q.d; if (!known.has(k)) known.set(k, hop(p.d, q.d, step * 1.5 + 60)); v = known.get(k); t = v === null ? 7 : .25 + .5 * v.length; }
        if (cost[j] + t < b) { b = cost[j] + t; from = j; via = v; }
      }); }
      nc.push(b + q.c); bk.push([from, via]);
    }
    back.push({ c, bk, p: prev.i === undefined ? -1 : prev.i }); prev = c; prev.i = i; cost = nc;
  }
  // walk back along the best chain
  const pick = new Array(n).fill(null); if (prev.length) { let i = prev.i, j = cost.indexOf(Math.min(...cost)); while (i >= 0 && j >= 0) { const s = back[i]; pick[i] = { ...s.c[j], via: s.bk[j][1] || [] }; j = s.bk[j][0]; i = s.p; } }
  const Z = new Float32Array(n).fill(NaN), hs = new Map(), parts = [];
  for (let i = 0; i < n; i++) {
    const p = pick[i], d = p ? p.d : -1; let q = parts[parts.length - 1];
    if (p) { let h = hs.get(d); if (!h) hs.set(d, h = g.heights(d)); let k = 1; while (k < h.length - 1 && h[k][0] < p.r) k++; const w = h[k][0] - h[k - 1][0]; Z[i] = h[k - 1][1] + (w ? (p.r - h[k - 1][0]) / w : 0) * (h[k][1] - h[k - 1][1]); }
    if (!q || q.d !== d) { if (q) { q.b = (D[i] + D[i - 1]) / 2; q.j = i; } parts.push(q = { d, a: q ? q.b : 0, b: 0, i: q ? i - 1 : 0, j: 0, via: p ? p.via : [] }); }
  }
  const z = parts[parts.length - 1]; z.b = D[n - 1]; z.j = n - 1;
  let a = -1; for (let i = 0; i <= n; i++) if (i === n || !Number.isNaN(Z[i])) { for (let k = a + 1; k < i; k++) Z[k] = a < 0 ? (i < n ? Z[i] : 0) : i === n ? Z[a] : Z[a] + (Z[i] - Z[a]) * (k - a) / (i - a); a = i; }
  return { parts, Z };
};
// [share of the allowance, how many different first picks to try]; patience is in ms, for slower phones
LW.TUNE = { steps: [[.35, 2], [.65, 2], [1, 2]], loops: [[.5, 2], [.75, 2], [1, 4]], patience: 9000, polish: 2, mus: [.6, 2, 6], evals: 120, first: [180, 40, 90, 20], same: 4, cuts: [.4, .15] };

function rivalSide(P, n, d1, d2) {
  const g = P.g, me = norm(g.hs[d2] - g.arrive(d1)); let l = 0, r = 0;
  for (let q = g.off[n]; q < g.off[n + 1]; q++) {
    const z = g.adj[q]; if (z === d2 || z === (d1 ^ 1) || !P.ok(z)) continue;
    const b = norm(g.hs[z] - g.arrive(d1)); if (Math.abs(b) > 60) continue;
    if (b < me) l++; else r++;
  }
  return l > r ? 'right' : 'left';
}
const ord = LW.ord = n => n + (['th', 'st', 'nd', 'rd'][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] || 'th');

function slice(c, a, b) {
  const n = c.length / 2, d = [0]; const k = Math.cos(c[1] * RAD);
  for (let i = 1; i < n; i++) d.push(d[i - 1] + Math.hypot((c[2 * i] - c[2 * i - 2]) * k, c[2 * i + 1] - c[2 * i - 1]));
  const L = d[n - 1] || 1, s0 = a * L, s1 = b * L, out = [];
  const at = s => { let i = 1; while (i < n - 1 && d[i] < s) i++; const q = d[i] - d[i - 1], r = q ? (s - d[i - 1]) / q : 0; return [c[2 * i - 2] + (c[2 * i] - c[2 * i - 2]) * r, c[2 * i - 1] + (c[2 * i + 1] - c[2 * i - 1]) * r]; };
  out.push(...at(s0)); for (let i = 0; i < n; i++) if (d[i] > s0 && d[i] < s1) out.push(c[2 * i], c[2 * i + 1]); out.push(...at(s1));
  return out;
}

/* bends you would have to slow well down for, for the curve-ahead sign */
// total climbing, ignoring wiggles too small to feel (4 m)
LW.climb = z => { let up = 0, ref = z[0]; for (const v of z) if (v > ref) { up += v - ref; ref = v; } else if (v < ref - 4) ref = v; return up; };
const bends = LW.bends = function (rt, steps) {
  const { xy, cum, segs } = rt, out = [], n = cum.length, D = cum[n - 1], ds = 12, m = Math.floor(D / ds);
  if (m < 10) return out;
  const X = new Float64Array(m + 1), Y = new Float64Array(m + 1); let j = 1;
  const k = Math.cos(xy[1] * RAD) * 111320;
  for (let i = 0; i <= m; i++) { const s = i * ds; while (j < n - 1 && cum[j] < s) j++; const q = cum[j] - cum[j - 1], r = q ? (s - cum[j - 1]) / q : 0; X[i] = (xy[2 * j - 2] + (xy[2 * j] - xy[2 * j - 2]) * r) * k; Y[i] = (xy[2 * j - 1] + (xy[2 * j + 1] - xy[2 * j - 1]) * r) * 110574; }
  let si = 0, st = 0; const w = 3; let run = null;
  for (let i = w; i <= m - w; i++) {
    const a1 = Math.atan2(X[i] - X[i - w], Y[i] - Y[i - w]), a2 = Math.atan2(X[i + w] - X[i], Y[i + w] - Y[i]);
    let da = a2 - a1; if (da > Math.PI) da -= 2 * Math.PI; if (da < -Math.PI) da += 2 * Math.PI;
    const s = i * ds, kap = da / (w * ds); while (si < segs.length - 1 && cum[segs[si].b] < s) si++;
    const v = segs[si].mph * .447, vc = Math.sqrt(3 / Math.max(1e-6, Math.abs(kap)));
    const hot = segs[si].mph >= 35 && vc < v * .62;
    if (hot && run && Math.sign(kap) === run.sg && s - run.end < 40) { run.end = s; run.turn += Math.abs(kap) * ds; }
    else if (hot) { if (run) out.push(run); run = { at: s, end: s, sg: Math.sign(kap), turn: Math.abs(kap) * ds }; }
  }
  if (run) out.push(run);
  return out.filter(b => { while (st < steps.length - 1 && steps[st].at < b.at - 60) st++; return b.turn > .5 && !steps.some(s => !s.soft && Math.abs(s.at - b.at) < 60); })
    .map(b => ({ at: b.at, end: b.end, side: b.sg < 0 ? 'left' : 'right', hairpin: b.turn > 2.1 }));
};
})(typeof self !== 'undefined' ? self : globalThis);
