// node test/trace.js <data dir>: drives planned trips with GPS noise and checks the recap puts them back on the same roads
const { LW, load, places } = require('./lib'); require('../app/nav.js'); let bad = 0; const ok = (c, m) => { if (!c) { bad++; if (bad < 20) console.log('  FAIL', m); } };
let seed = 11; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647, gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-9)) * Math.cos(6.283 * rnd());
for (const dir of process.argv.slice(2)) {
  const { g } = load(dir), P = new LW.Planner(g, {}), pl = places(dir); let n = 0, right = 0, all = 0, ms = 0, zerr = 0, zn = 0, pts = 0;
  for (let k = 0; k < 40; k++) {
    const a = pl[Math.floor(rnd() * pl.length)], b = pl[Math.floor(rnd() * pl.length)], A = P.snap(a[3], a[2]), B = P.snap(b[3], b[2]); if (!A || !B || A.e === B.e || LW.hav(A.lat, A.lon, B.lat, B.lon) < 1500) continue; const r = P.plan(A, B, [0, 900, 2400][k % 3]); if (!r) continue; const R = P.finish(r, A, B), nav = new LW.Nav(R);
    const x = [], y = [], tr = [], zt = []; let s = 0, dx = 0, dy = 0; const noise = [3, 5, 8][k % 3];
    while (s < R.meters) { const p = nav.point(s); dx = dx * .85 + gauss() * noise * .53; dy = dy * .85 + gauss() * noise * .53; x.push(p.lon + dx / (111320 * Math.cos(p.lat * Math.PI / 180))); y.push(p.lat + dy / 110574); tr.push(R.segs[nav.segAt(s)].e); let i = 1; while (i < R.ele.length - 1 && R.ele[i][0] < s) i++; const [d0, z0] = R.ele[i - 1], [d1, z1] = R.ele[i]; zt.push(z0 + (d1 > d0 ? (s - d0) / (d1 - d0) : 0) * (z1 - z0)); s += 18 + rnd() * 10; }
    const D = [0]; for (let i = 1; i < x.length; i++) D.push(D[i - 1] + LW.hav(y[i - 1], x[i - 1], y[i], x[i])); const t = performance.now(), h = LW.trace(g, x, y, D); ms += performance.now() - t; n++; pts += x.length;
    const on = new Array(x.length); for (const p of h.parts) for (let i = 0; i < x.length; i++) if (D[i] >= p.a && D[i] <= p.b) on[i] = p.d >> 1;
    for (let i = 0; i < x.length; i++) { const w = Math.min(x.length - 1, i + 1), v = Math.max(0, i - 1); all++; if (on[i] === tr[i] || on[i] === tr[w] || on[i] === tr[v]) right++; zerr += Math.abs(h.Z[i] - zt[i]); zn++; }
    ok(h.parts[0].a === 0 && Math.abs(h.parts[h.parts.length - 1].b - D[D.length - 1]) < 1, 'covers the whole track'); for (let i = 1; i < h.parts.length; i++) ok(Math.abs(h.parts[i].a - h.parts[i - 1].b) < 1e-6, 'gap between parts');
  }
  console.log(`${dir}: ${n} drives, ${pts} points, on the right road ${(100 * right / all).toFixed(1)}%, height off by ${(zerr / zn).toFixed(1)} m, ${(ms / n).toFixed(0)} ms each`); ok(right / all > .96, 'too many points on the wrong road');
}
console.log(bad ? bad + ' problems' : 'all good'); process.exit(bad ? 1 : 0);
