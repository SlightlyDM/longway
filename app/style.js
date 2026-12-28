/* Long Way: how the map looks, by day and by night */
(function () {
'use strict';
const LW = self.LW = self.LW || {};
// dull to brilliant
LW.RAMP = [[0, '#74848f'], [.2, '#8f9a8c'], [.35, '#f2b705'], [.55, '#f07d00'], [.8, '#d3122f']];
LW.funColor = f => { let c = LW.RAMP[0][1]; for (const [k, v] of LW.RAMP) if (f >= k) c = v; return c; };
const ramp = (p, scale = 1) => ['interpolate', ['linear'], p, ...LW.RAMP.flatMap(([k, v]) => [k * scale, v])];
const DAY = { land: '#f3f4f1', built: '#e8e9e6', green: '#d3e6c8', park: '#c6e0b8', water: '#a5cee8', road: '#ffffff', edge: '#c3c9c5', big: '#ffe08a', bigEdge: '#d6a83a', small: '#ffffff', text: '#26332d', halo: '#ffffffd9', place: '#13201b', case_: '#0d2c22' };
const NIGHT = { land: '#17211e', built: '#1d2926', green: '#1a2f22', park: '#1c3726', water: '#10303f', road: '#46554f', edge: '#0e1513', big: '#7a6a3a', bigEdge: '#0e1513', small: '#35423d', text: '#c9d4cf', halo: '#111a17e6', place: '#f1f6f3', case_: '#ffffff' };
const w = (...s) => ['interpolate', ['exponential', 1.5], ['zoom'], ...s];

LW.mapStyle = function (night, fun) {
  const C = night ? NIGHT : DAY, font = ['Noto Sans Medium'];
  const road = (id, filter, lo, width, color, edge) => [
    { id: id + '-edge', type: 'line', source: 'lw', 'source-layer': 'road', minzoom: lo, filter, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': edge, 'line-width': w(...width.flatMap(([z, x]) => [z, x * 1.25 + (z > 9 ? 1.4 : .4)])) } },
    { id, type: 'line', source: 'lw', 'source-layer': 'road', minzoom: lo, filter, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': color, 'line-width': w(...width.flat()) } }];
  const cls = (...c) => ['in', ['get', 'c'], ['literal', c]];
  const r5 = road('r-small', cls(5, 6, 7), 11, [[11, .5], [13, 1.6], [16, 9], [19, 26]], C.small, C.edge);
  const r4 = road('r-mid', cls(3, 4), 8, [[8, .5], [11, 1.5], [13, 3.2], [16, 13], [19, 34]], C.road, C.edge);
  const r2 = road('r-main', cls(1, 2), 5, [[5, .5], [9, 1.4], [13, 4.5], [16, 16], [19, 40]], C.big, C.bigEdge);
  const r0 = road('r-fwy', cls(0), 5, [[5, .8], [9, 2], [13, 5], [16, 17], [19, 44]], C.big, C.bigEdge);
  const S = LW.sources;
  return {
    version: 8, glyphs: 'lw://fonts/{fontstack}/{range}.pbf',
    sources: {
      lw: { type: 'vector', tiles: ['lw://data/map/{z}/{x}/{y}.pbf'], minzoom: 5, maxzoom: 12, bounds: S.bounds, attribution: '© OpenStreetMap contributors' },
      ...(S.shade ? { shade: { type: 'raster', tiles: ['lw://data/shade/{z}/{x}/{y}.png'], tileSize: 256, minzoom: 5, maxzoom: 11, bounds: S.bounds } } : {}),
      sel: { type: 'geojson', data: S.sel || { type: 'FeatureCollection', features: [] } },
      route: { type: 'geojson', data: S.route || { type: 'FeatureCollection', features: [] } },
    },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': C.land } },
      { id: 'built', type: 'fill', source: 'lw', 'source-layer': 'built', paint: { 'fill-color': C.built } },
      { id: 'green', type: 'fill', source: 'lw', 'source-layer': 'green', paint: { 'fill-color': C.green } },
      { id: 'park', type: 'fill', source: 'lw', 'source-layer': 'park', paint: { 'fill-color': C.park, 'fill-opacity': .75 } },
      ...(S.shade ? [{ id: 'shade', type: 'raster', source: 'shade', layout: { visibility: LW.hills === false ? 'none' : 'visible' }, paint: { 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 6, night ? .55 : .8, 12, night ? .6 : .9, 16, night ? .4 : .6], 'raster-fade-duration': 150 } }] : []),
      { id: 'water', type: 'fill', source: 'lw', 'source-layer': 'water', paint: { 'fill-color': C.water } },
      { id: 'river', type: 'line', source: 'lw', 'source-layer': 'river', paint: { 'line-color': C.water, 'line-width': ['interpolate', ['linear'], ['zoom'], 9, ['case', ['==', ['get', 'k'], 0], 1, .3], 15, ['case', ['==', ['get', 'k'], 0], 6, 2.5]] } },
      r5[0], r4[0], r2[0], r0[0], r5[1], r4[1], r2[1], r0[1],
      { id: 'fun', type: 'line', source: 'lw', 'source-layer': 'road', layout: { visibility: fun ? 'visible' : 'none', 'line-cap': 'round', 'line-join': 'round', 'line-sort-key': ['get', 'f'] }, filter: ['>=', ['get', 'f'], 25],
        paint: { 'line-color': ramp(['get', 'f'], 100), 'line-width': w(6, 1, 9, 2.2, 13, 5, 16, 14) } },
      { id: 'sel', type: 'line', source: 'sel', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': night ? '#ffffff' : '#0d2c22', 'line-width': w(7, 13, 11, 18, 14, 25, 17, 40) } },
      { id: 'sel-in', type: 'line', source: 'sel', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': night ? '#0d2c22' : '#ffffff', 'line-width': w(7, 9, 11, 13, 14, 19, 17, 33) } },
      { id: 'route-edge', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': C.case_, 'line-width': w(7, 5, 11, 8, 14, 13, 17, 26) } },
      { id: 'route', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ramp(['get', 'f']), 'line-width': w(7, 3, 11, 5, 14, 9, 17, 19) } },
      { id: 'poi', type: 'circle', source: 'lw', 'source-layer': 'poi', minzoom: 11.5, filter: ['in', ['get', 'k'], ['literal', ['fuel', 'view']]], paint: { 'circle-radius': 5, 'circle-color': ['match', ['get', 'k'], 'fuel', '#1467d8', '#00694e'], 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 } },
      { id: 'l-name', type: 'symbol', source: 'lw', 'source-layer': 'road', minzoom: 13, filter: ['has', 'n'], layout: { 'symbol-placement': 'line', 'text-field': ['get', 'n'], 'text-font': font, 'text-size': 13, 'symbol-spacing': 350 }, paint: { 'text-color': C.text, 'text-halo-color': C.halo, 'text-halo-width': 1.6 } },
      { id: 'l-ref', type: 'symbol', source: 'lw', 'source-layer': 'road', minzoom: 8, filter: ['has', 'r'], layout: { 'symbol-placement': 'line', 'text-field': ['get', 'r'], 'text-font': font, 'text-size': 13, 'text-rotation-alignment': 'viewport', 'symbol-spacing': 260, 'text-padding': 14, 'symbol-sort-key': ['get', 'c'] }, paint: { 'text-color': C.text, 'text-halo-color': C.halo, 'text-halo-width': 2.5 } },
      { id: 'l-peak', type: 'symbol', source: 'lw', 'source-layer': 'poi', minzoom: 8, filter: ['==', ['get', 'k'], 'peak'], layout: { visibility: LW.hills === false ? 'none' : 'visible', 'icon-image': night ? 'peak-n' : 'peak', 'icon-anchor': 'bottom', 'icon-padding': 2, 'text-field': ['format', ['get', 'n'], {}, ['case', ['has', 'e'], ['concat', '\n', ['number-format', ['get', 'e'], { locale: 'en-US' }], ' ft'], ''], { 'font-scale': .88 }], 'text-font': font, 'text-size': 13, 'text-anchor': 'top', 'text-offset': [0, .15], 'text-max-width': 8, 'text-padding': 6, 'text-optional': true, 'symbol-sort-key': ['-', 0, ['coalesce', ['get', 'e'], 0]] }, paint: { 'text-color': night ? '#e0c79a' : '#6b4a1c', 'text-halo-color': C.halo, 'text-halo-width': 1.8 } },
      { id: 'l-poi', type: 'symbol', source: 'lw', 'source-layer': 'poi', minzoom: 12, filter: ['!=', ['get', 'k'], 'peak'], layout: { 'text-field': ['get', 'n'], 'text-font': font, 'text-size': 12.5, 'text-offset': [0, .9], 'text-anchor': 'top', 'text-optional': true, 'text-max-width': 8 }, paint: { 'text-color': C.text, 'text-halo-color': C.halo, 'text-halo-width': 1.5 } },
      { id: 'l-place', type: 'symbol', source: 'lw', 'source-layer': 'place', layout: { 'text-field': ['get', 'n'], 'text-font': font, 'text-size': ['interpolate', ['linear'], ['zoom'], 6, ['match', ['get', 'k'], 'city', 15, 12], 12, ['match', ['get', 'k'], 'city', 24, 'town', 19, 'park', 14, 'village', 16, 14]], 'text-max-width': 8, 'symbol-sort-key': ['-', 0, ['get', 'p']] }, paint: { 'text-color': ['match', ['get', 'k'], 'park', night ? '#8fd0a5' : '#2f6b3b', 'lake', night ? '#84bede' : '#2b6890', C.place], 'text-halo-color': C.halo, 'text-halo-width': 2 } },
    ],
  };
};
LW.sources = {};
LW.icon = (map, id) => {                         // the little mountain, drawn when the map first asks for it
  if (id !== 'peak' && id !== 'peak-n') return; const c = document.createElement('canvas'); c.width = 40; c.height = 34; const x = c.getContext('2d'); x.lineJoin = 'round'; x.lineWidth = 5; x.strokeStyle = id === 'peak' ? '#fff' : '#111a17'; x.fillStyle = id === 'peak' ? '#6b4a1c' : '#e0c79a';
  x.beginPath(); x.moveTo(4, 30); x.lineTo(16, 7); x.lineTo(23, 18); x.lineTo(27, 13); x.lineTo(36, 30); x.closePath(); x.stroke(); x.fill(); if (!map.hasImage(id)) map.addImage(id, x.getImageData(0, 0, 40, 34), { pixelRatio: 2 });
};

/* maneuver arrows, drawn from the actual turn angle */
LW.stopSign = k => {
  const V = (b, x) => `<svg viewBox="0 0 64 64" class="sg">${b}${x || ''}</svg>`, oct = (f, st, da = '') => `<path d="M20 3h24l17 17v24L44 61H20L3 44V20z" fill="${f}" stroke="${st}" stroke-width="4" ${da}/>`, T = (t, y, n, c = '#fff') => `<text x="32" y="${y}" text-anchor="middle" font-size="${n}" font-weight="800" fill="${c}" stroke="none">${t}</text>`;
  if (k === 'stop') return V(oct('#c1121f', '#fff'), T('STOP', 40, 20));
  if (k === 'allway') return V(oct('#c1121f', '#fff'), T('STOP', 34, 19) + T('ALL WAY', 48, 9.500));
  if (k === 'likely') return V(oct('#fcc200', '#111', 'stroke-dasharray="7 5"'), T('STOP?', 39, 17, '#111'));
  if (k === 'yield') return V('<path d="M4 8h56L32 58z" fill="#fff" stroke="#c1121f" stroke-width="7"/>', T('YIELD', 25, 11, '#c1121f'));
  if (k === 'signal') return V('<rect x="17" y="3" width="30" height="58" rx="8" fill="#111" stroke="#fff" stroke-width="3"/><circle cx="32" cy="15" r="7" fill="#e5383b" stroke="none"/><circle cx="32" cy="32" r="7" fill="#fcc200" stroke="none"/><circle cx="32" cy="49" r="7" fill="#2dbd6e" stroke="none"/>');
  if (k === 'rail') return V('<circle cx="32" cy="32" r="28" fill="#fcc200" stroke="#111" stroke-width="4"/><path d="M14 14 50 50M50 14 14 50" stroke="#111" stroke-width="6"/>', T('R', 37, 15, '#111').replace('x="32"', 'x="14"') + T('R', 37, 15, '#111').replace('x="32"', 'x="50"'));
  return V('<path d="M32 3 61 32 32 61 3 32z" fill="#fcc200" stroke="#111" stroke-width="4"/>', T('CATTLE', 31, 10.500, '#111') + T('GUARD', 42, 10.500, '#111'));
};
LW.arrow = function (s) {
  const T = s.type, S = (d, x = '') => `<svg viewBox="0 0 48 48"><path d="${d}"/>${x}</svg>`;
  const head = (x, y, a, n = 9) => { const p = k => `${(x + n * Math.sin(k)).toFixed(1)} ${(y - n * Math.cos(k)).toFixed(1)}`; return `M${p(a + 2.4)}L${x.toFixed(1)} ${y.toFixed(1)}L${p(a - 2.4)}`; };
  if (T === 'arrive') return S('M14 44V6M14 8h22l-6 8 6 8H14');
  if (T === 'uturn') return S('M34 43V18a10 10 0 0 0-20 0v16' + 'M7 27l7 8 7-8');
  if (T === 'ferry') return S('M6 30h36l-6 11H12zM14 30V18h20v12M24 18V8');
  if (T === 'start' || T === 'continue') return S('M24 44V6M14 16 24 6l10 10');
  if (T === 'roundabout') {
    const a = (s.angle || 0) * Math.PI / 180, r = 9, x = 24 + r * Math.sin(a), y = 22 - r * Math.cos(a), x2 = 24 + 20 * Math.sin(a), y2 = 22 - 20 * Math.cos(a);
    return S(`M24 46V31M24 13a9 9 0 1 0 .01 0M${x.toFixed(1)} ${y.toFixed(1)}L${x2.toFixed(1)} ${y2.toFixed(1)}` + head(x2, y2, a, 8));
  }
  let a = s.angle || 0; const l = /left/.test(T) ? -1 : 1;
  if (/keep|ramp|merge/.test(T)) a = l * 38; else a = l * Math.max(35, Math.min(150, Math.abs(a)));
  if (T === 'merge') return S('M24 44V6M14 16 24 6l10 10M38 40 26 26');
  const q = a * Math.PI / 180, bx = 24 - l * 7, by = 25, ex = bx + 19 * Math.sin(q), ey = by - 19 * Math.cos(q);
  return S(`M${bx} 44V${by}L${ex.toFixed(1)} ${ey.toFixed(1)}` + head(ex, ey, q, 11));
};
LW.shield = r => r.split(' / ').map(x => { const fm = /^(FM|RM|RR|CR)\b/.test(x); return `<i class="shield${fm ? ' fm' : ''}">${LW.esc(x)}</i>`; }).join(' ');
LW.esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
})();
