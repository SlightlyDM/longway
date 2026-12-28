/* Long Way: turn-by-turn. Takes GPS fixes, says where you are on the trip,
   what comes next, what to say out loud, and when you've left the route. */
(function (root) {
'use strict';
const LW = root.LW = root.LW || {};
const RAD = Math.PI / 180, FT = 3.28084, MI = 1609.344;

/* ------------------------------------------------------------- wording */
LW.dist = function (m) {                         // what the screen shows
  const ft = m * FT;
  if (ft < 1000) return [String(Math.max(0, Math.round(ft / 50) * 50)), 'ft'];
  const mi = m / MI;
  return [mi < 9.95 ? mi.toFixed(1) : String(Math.round(mi)), 'mi'];
};
LW.sayDist = function (m) {                      // what the voice says
  const ft = m * FT, mi = m / MI;
  if (ft < 1000) return Math.max(100, Math.round(ft / 100) * 100) + ' feet';
  if (mi < .35) return 'a quarter mile';
  if (mi < .62) return 'half a mile';
  if (mi < .88) return 'three quarters of a mile';
  if (mi < 1.3) return 'one mile';
  if (mi < 1.75) return 'one and a half miles';
  return Math.round(mi) + ' miles';
};
LW.dur = function (s) {
  const m = Math.max(0, Math.round(s / 60)); if (m < 60) return m + ' min';
  return Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + m % 60 + ' min' : '');
};
// "FM 1488" is said "F M 14 88", the way people here say it
const digits = n => {
  const two = s => s[0] === '0' ? (s[1] === '0' ? 'hundred' : 'oh ' + s[1]) : s;
  if (n.length === 4 && !n.endsWith('00')) return n.slice(0, 2) + ' ' + two(n.slice(2));
  if (n.length === 3) return n[0] + ' ' + two(n.slice(1));
  return n;
};
const KIND = { FM: 'F M', RM: 'R M', RR: 'Ranch Road', TX: 'Highway', SH: 'Highway', US: 'U S', I: 'I', CR: 'County Road', PR: 'Park Road', BU: 'Business', LP: 'Loop', SL: 'Loop', SP: 'Spur', SS: 'Spur' };
LW.speakable = t => t
  .replace(/\bN\b/g, 'North').replace(/\bS\b/g, 'South').replace(/\bE\b/g, 'East').replace(/\bW\b/g, 'West')
  .replace(/\bRd\b/g, 'Road').replace(/\bDr\b/g, 'Drive').replace(/\bLn\b/g, 'Lane').replace(/\bHwy\b/g, 'Highway').replace(/\bBlvd\b/g, 'Boulevard').replace(/\bPkwy\b/g, 'Parkway')
  .replace(/\b(FM|RM|RR|TX|SH|US|I|CR|PR|LP|SL|SP|SS)[ -]?(\d{1,4})([A-Z]?)\b/g, (_, k, n, s) => KIND[k] + ' ' + digits(n) + (s ? ' ' + s : '')).replace(/ \/ /g, ', ');

/* ------------------------------------------------------------ following */
class Nav {
  constructor(route, o = {}) {
    this.r = route; this.o = o; this.pos = 0; this.i = 0; this.step = 0; this.said = new Set(); this.off = 0; this.done = false;
    this.speed = 0; this.quietUntil = 0; this.scale = 1;
  }
  // closest point on the trip between two distances along it
  match(lat, lon, from, to, heading) {
    const { xy, cum } = this.r, kx = Math.cos(lat * RAD) * 111320, ky = 110574, n = cum.length;
    let i = this._ix(from), best = null;
    for (; i < n - 1 && cum[i] <= to; i++) {
      const x0 = (xy[2 * i] - lon) * kx, y0 = (xy[2 * i + 1] - lat) * ky, ux = (xy[2 * i + 2] - lon) * kx - x0, uy = (xy[2 * i + 3] - lat) * ky - y0;
      const l2 = ux * ux + uy * uy; if (!l2) continue;
      const t = Math.min(1, Math.max(0, -(x0 * ux + y0 * uy) / l2)), d = Math.hypot(x0 + ux * t, y0 + uy * t);
      let s = d; const h = (Math.atan2(ux, uy) / RAD + 360) % 360;
      if (heading != null) { const a = Math.abs(LW.norm(h - heading)); if (a > 60) s += a * .35; }
      if (!best || s < best.s - .01) best = { s, d, i, at: cum[i] + Math.sqrt(l2) * t, h, lon: lon + (x0 + ux * t) / kx, lat: lat + (y0 + uy * t) / ky };
    }
    return best;
  }
  _ix(at) { const c = this.r.cum; let a = 0, b = c.length - 1; while (a < b) { const m = a + b + 1 >> 1; if (c[m] <= at) a = m; else b = m - 1; } return a; }
  timeAt(at) { const { cum, tcum } = this.r, i = Math.min(this._ix(at), cum.length - 2), L = cum[i + 1] - cum[i]; return tcum[i] + (L ? (at - cum[i]) / L : 0) * (tcum[i + 1] - tcum[i]); }
  point(at) { const { cum, xy } = this.r, i = Math.min(this._ix(Math.max(0, at)), cum.length - 2), L = cum[i + 1] - cum[i], t = L ? Math.min(1, Math.max(0, (at - cum[i]) / L)) : 0; return { lon: xy[2 * i] + (xy[2 * i + 2] - xy[2 * i]) * t, lat: xy[2 * i + 1] + (xy[2 * i + 3] - xy[2 * i + 1]) * t, h: LW.bearing(xy[2 * i + 1], xy[2 * i], xy[2 * i + 3], xy[2 * i + 2]) }; }
  segAt(at) { const s = this.r.segs, i = this._ix(at); let a = 0, b = s.length - 1; while (a < b) { const m = a + b + 1 >> 1; if (s[m].a <= i) a = m; else b = m - 1; } return a; }

  /* fix: {lat, lon, speed (m/s), heading, acc, t (ms)} */
  update(fix) {
    const r = this.r, say = [], acc = fix.acc || 10;
    if (fix.speed != null && fix.speed >= 0) this.speed = this.speed * .4 + fix.speed * .6;
    const v = this.speed, hd = v > 3 ? fix.heading : null;
    const reach = Math.max(250, v * 12 + acc * 2);
    let m = this.match(fix.lat, fix.lon, Math.max(0, this.pos - 60), this.pos + reach, hd);
    const tol = Math.max(22, Math.min(70, acc * 1.8 + 8));
    if (!m || m.d > tol) {
      // maybe we took a shortcut and are already further along
      const f = this.match(fix.lat, fix.lon, this.pos, r.meters, hd);
      if (f && f.d < 22 && f.s < 30 && v > 3 && (this.jump = (this.jump || 0) + 1) >= 4) { m = f; this.jump = 0; }
    } else this.jump = 0;
    if (!m || m.d > tol) this.off += m && m.d > tol * 2.2 ? 2 : 1; else { this.off = 0; this.pos = Math.max(this.pos - 40, m.at); this.snap = m; }
    const offRoute = this.off >= 5;
    while (this.step < r.steps.length - 1 && r.steps[this.step].at <= this.pos + 4) this.step++;
    const st = r.steps[this.step], to = Math.max(0, st.at - this.pos), after = r.steps[this.step + 1];
    const left = Math.max(0, r.meters - this.pos), tl = Math.max(0, r.seconds - this.timeAt(this.pos));
    if (!offRoute && !this.done && !this.off) {
      const near = Math.max(45, v * 5.5), prep = Math.max(320, v * 22), k = this.step, go = (tag, text) => { const id = k + tag; if (!this.said.has(id)) { this.said.add(id); say.push(LW.speakable(text)); } };
      const then = after && after.at - st.at < Math.max(150, v * 7) && after.type !== 'arrive' ? ', then ' + low(after.text) : '';
      if (st.type === 'arrive') { if (to < 25 || (left < 60 && v < 1.5)) { this.done = true; go('now', 'You have arrived'); } else if (to < prep) go('prep', `In ${LW.sayDist(to)}, you will arrive`); }
      else if (to < near) { this.said.add(k + 'prep'); this.said.add(k + 'far'); go('now', st.text + then); }
      else if (to < prep) { this.said.add(k + 'far'); go('prep', `In ${LW.sayDist(to)}, ${low(st.text)}${then}`); }
      else if (to < 1750 && to > 1350 && v > 19 && !st.soft) go('far', `In one mile, ${low(st.text)}`);
      else if (to > 3200) { const p = r.steps[this.step - 1]; if (p && this.pos - p.at < 400 && this.pos - p.at > 60) go('cruise', `Continue${p.road ? ' on ' + p.road : ''} for ${LW.sayDist(to)}`); }
    }
    const sg = r.segs[this.segAt(this.pos)];
    let bend = null;
    if (r.bends && v > 6) { const w = Math.max(90, v * 8); for (const b of r.bends) if (b.at > this.pos - 5 && b.at - this.pos < w) { bend = b; break; } }
    // the next thing that could stop you
    let stop = null; const o = this.o.signs === false || offRoute || this.done ? [] : r.stops || [];
    if (this.k === undefined || this.k0 > this.pos) this.k = 0; this.k0 = this.pos; while (this.k < o.length && o[this.k].at < this.pos - 8) this.k++;
    if (o[this.k]) {
      const s = o[this.k], far = s.at - this.pos; if (far < Math.max(200, v * 17)) stop = { ...s, to: Math.max(0, far) };
      if (v > 13 && !this.off && far < Math.max(140, v * 11) && far > 30 && s.kind !== 'signal' && !this.said.has('s' + this.k)) {
        this.said.add('s' + this.k); const turn = Math.abs(st.at - s.at) < 60 && !st.soft && st.type !== 'arrive', w = { stop: 'Stop sign', allway: 'Stop sign', yield: 'Yield', rail: 'Railroad crossing', cattle: 'Cattle guard', likely: 'Likely stop' }[s.kind];
        say.push(LW.speakable(turn && s.kind !== 'rail' && s.kind !== 'cattle' ? `${w} at the turn` : `${w} ahead${s.kind === 'likely' && s.road ? ', at ' + s.road : ''}`));
      }
    }
    return { stop, offRoute, wobble: this.off > 0, pos: this.pos, to, step: st, then: after && after.at - st.at < 400 && after.type !== 'arrive' ? after : null, left, timeLeft: tl * this.scale, say, seg: sg, bend, done: this.done, snap: this.off ? null : this.snap, speed: v };
  }
}
// height at a point on the trip
LW.eleAt = (r, m) => { const e = r.ele; let a = 0, b = e.length - 1; while (a < b - 1) { const k = a + b >> 1; if (e[k][0] <= m) a = k; else b = k; } const w = e[b][0] - e[a][0]; return e[a][1] + (w > 0 ? Math.min(1, Math.max(0, (m - e[a][0]) / w)) : 0) * (e[b][1] - e[a][1]); };
const low = s => s[0].toLowerCase() + s.slice(1);
LW.Nav = Nav;
})(typeof self !== 'undefined' ? self : globalThis);
