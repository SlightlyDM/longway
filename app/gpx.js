/* Long Way: writes a trip as a route file for OsmAnd.
   OsmAnd keeps the turns in a file untouched when its creator is "OsmAndRouter": each <rtept> holds a turn code,
   the seconds until the next turn, and the number of the track point where the turn happens. */
(function (root) {
'use strict';
const LW = root.LW = root.LW || {};
const x = s => String(s).replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]);
const TURN = { left: 'TL', right: 'TR', 'slight-left': 'TSLL', 'slight-right': 'TSLR', 'sharp-left': 'TSHL', 'sharp-right': 'TSHR', 'keep-left': 'KL', 'keep-right': 'KR', 'ramp-left': 'TSLL', 'ramp-right': 'TSLR', uturn: 'TU' };
LW.gpx = function (r, title) {
  const { xy, cum, tcum, steps } = r, n = cum.length, keep = new Uint8Array(n), kx = Math.cos(xy[1] * Math.PI / 180) * 111320, ky = 110574;
  keep[0] = keep[n - 1] = 1; for (const s of steps) keep[s.i] = 1;
  // thin the line to within 2.5 m, never dropping a turn
  const stack = []; for (let a = 0, i = 1; i < n; i++) if (keep[i]) { stack.push([a, i]); a = i; }
  while (stack.length) {
    const [a, b] = stack.pop(); if (b - a < 2) continue;
    const ax = xy[2 * a] * kx, ay = xy[2 * a + 1] * ky, dx = xy[2 * b] * kx - ax, dy = xy[2 * b + 1] * ky - ay, l2 = dx * dx + dy * dy; let far = 2.5, at = -1;
    for (let i = a + 1; i < b; i++) { const px = xy[2 * i] * kx - ax, py = xy[2 * i + 1] * ky - ay, t = l2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / l2)) : 0, d = Math.hypot(px - t * dx, py - t * dy); if (d > far) { far = d; at = i; } }
    if (at > 0) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  const slot = new Int32Array(n), trk = []; for (let i = 0; i < n; i++) if (keep[i]) { slot[i] = trk.length; trk.push(`<trkpt lat="${xy[2 * i + 1].toFixed(6)}" lon="${xy[2 * i].toFixed(6)}"/>`); }
  const st = steps.filter(s => s.type !== 'arrive'), rte = st.map((s, k) => {
    const next = k + 1 < st.length ? tcum[st[k + 1].i] : r.seconds, code = s.type === 'roundabout' ? 'RNDB' + s.exit : TURN[s.type] || 'C';
    const to = /^toward /.test(s.road) ? s.road.slice(7) : '';
    return `<rtept lat="${xy[2 * s.i + 1].toFixed(6)}" lon="${xy[2 * s.i].toFixed(6)}"><desc>${x(s.text)}</desc><extensions><time>${Math.max(1, Math.round(next - tcum[s.i]))}</time><turn>${code}</turn>` +
      (s.angle != null && code !== 'C' ? `<turn-angle>${Math.round(s.angle)}</turn-angle>` : '') + (to ? `<dest>${x(to)}</dest>` : s.road ? `<street-name>${x(s.road)}</street-name>` : '') + `<offset>${slot[s.i]}</offset></extensions></rtept>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="OsmAndRouter" xmlns="http://www.topografix.com/GPX/1/1">\n<metadata><name>${x(title)}</name></metadata>\n<rte><name>${x(title)}</name>\n${rte.join('\n')}\n</rte>\n<trk><name>${x(title)}</name><trkseg>\n${trk.join('\n')}\n</trkseg></trk>\n</gpx>\n`;
};
})(typeof self !== 'undefined' ? self : globalThis);
