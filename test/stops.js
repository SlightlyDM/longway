// node test/stops.js <data dir>: checks heights and signs against the raw samples, driving roads both ways
const { LW, load, places } = require('./lib'); let bad = 0; const ok = (c, m) => { if (!c) { bad++; if (bad < 15) console.log('  FAIL', m); } };
for (const dir of process.argv.slice(2)) {
  const { g, blocks } = load(dir), P = new LW.Planner(g, {}), pl = places(dir), kinds = {}; let seed = 5; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  console.log(dir, 'signs along roads', [...g.ctl.values()].flat().reduce((o, c) => { const k = c.kind + '/' + c.dir; o[k] = (o[k] || 0) + 1; return o; }, {}), 'at junctions', [...g.nf.subarray(0, g.N)].reduce((o, v) => { if (v) o[v] = (o[v] || 0) + 1; return o; }, {}), 'height samples', g.hz.length);
  for (const [e, l] of g.ctl) for (const c of l) ok(c.at <= g.len[e] + 2 && c.kind > 0 && c.kind < 7 && c.dir > 0 && c.dir < 4, `sign off its road ${e} ${JSON.stringify(c)} ${g.len[e]}`);
  for (let e = 0; e < g.M; e++) { const a = g.heights(2 * e), b = g.heights(2 * e + 1); ok(a.length === b.length && a.every((x, i) => x[1] === b[b.length - 1 - i][1]), 'heights differ by direction'); }
  let n = 0, zs = 0; for (let k = 0; k < 60; k++) { const a = pl[Math.floor(rnd() * pl.length)], b = pl[Math.floor(rnd() * pl.length)], A = P.snap(a[3], a[2]), B = P.snap(b[3], b[2]); if (!A || !B || A.e === B.e) continue; const r = P.plan(A, B, 0); if (!r) continue; const R = P.finish(r, A, B); n++;
    let last = -1; for (const s of R.stops) { ok(s.at >= last && s.at <= R.meters + 1, 'order'); last = s.at; kinds[s.kind] = (kinds[s.kind] || 0) + 1; } for (let i = 1; i < R.stops.length; i++) ok(R.stops[i].at - R.stops[i - 1].at > 30 || R.stops[i].kind !== R.stops[i - 1].kind, 'two signs on one spot'); for (let i = 1; i < R.ele.length; i++) ok(R.ele[i][0] >= R.ele[i - 1][0] - .01 && Number.isFinite(R.ele[i][1]), 'height order'); zs += R.ele.length; }
  console.log('  trips', n, 'met', kinds, 'height points', zs);
}
console.log(bad ? bad + ' problems' : 'all good'); process.exit(bad ? 1 : 0);
