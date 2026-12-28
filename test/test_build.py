"""Checks the terrain and TxDOT joins with made-up inputs whose right answers are known."""
import sys, os, json, math, shutil, subprocess
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '../build'))
import numpy as np
from PIL import Image
import enrich, build_data as bd
PBF = sys.argv[1]
W = bd.read_ways(PBF, True); print(len(W.id), 'roads')
Z = 11; C = '/tmp/cache_test'; shutil.rmtree(C, ignore_errors=True)
# terrain that climbs steadily to the east: 40 m per km
npx = 256 * 2 ** Z; mpp = 40075016.7 * math.cos(math.radians(W.y.mean())) / npx
x0 = int((W.x.min() + 180) / 360 * 2 ** Z) * 256
height = lambda px: 200 + (px - x0) * mpp * 0.04
s = np.sin(np.radians(W.y)); tx = ((W.x + 180) / 360 * 2 ** Z).astype(int); ty = ((.5 - np.log((1 + s) / (1 - s)) / (4 * math.pi)) * 2 ** Z).astype(int)
for x in range(tx.min(), tx.max() + 1):
    for y in range(ty.min(), ty.max() + 1):
        h = np.tile(height(x * 256 + np.arange(256) + .5), (256, 1)) + 32768
        im = np.stack([h // 256, h % 256, (h % 1) * 256], -1).astype(np.uint8); d = f'{C}/terrain/{Z}/{x}'; os.makedirs(d, exist_ok=True); Image.fromarray(im).save(f'{d}/{y}.png')
dem, ox, oy, known = enrich.terrain(W.x, W.y, Z, C, 'cache', print)
px = (W.x + 180) / 360 * npx; py = (.5 - np.log((1 + s) / (1 - s)) / (4 * math.pi)) * npx
err = max(abs(bd.bilinear(dem, ox, oy, px[i], py[i]) - height(px[i])) for i in range(0, len(px), 97)); print('terrain error', round(err, 2), 'm'); assert err < 1.5
# fake TxDOT service: one numbered road gets a count, limit and surface; everything else is left out
target = max(set(r for r in W.rf if r), key=lambda r: sum(W.off[i + 1] - W.off[i] for i in range(len(W.id)) if W.rf[i] == r))
feats = [{'attributes': {'ADT_CUR': 777, 'SPD_MAX': 55, 'SRF_TYPE': 10}, 'geometry': {'paths': [np.column_stack([W.x[W.off[i]:W.off[i + 1]] + .00006, W.y[W.off[i]:W.off[i + 1]]]).round(5).tolist()]}} for i in range(len(W.id)) if W.rf[i] == target]
feats += feats * 60
def q(**k):
    if 'outStatistics' in k: return {'features': [{'attributes': {'a': 1, 'b': 3000}}]}
    return {'features': feats if k['where'].startswith('OBJECTID>=1 ') else []}
enrich._q = q
seg = enrich.txdot(C, True, print)
es, et = W.off[:-1], W.off[1:] - 1
a, sp, sf = enrich.match(seg, W, es, et, np.arange(len(es)))
on = np.array([r == target for r in W.rf]); print(target, 'matched', round(np.mean(a[on] == 777) * 100), '%; others wrongly matched', round(np.mean(a[~on] > 0) * 100, 1), '%')
assert np.mean(a[on] == 777) > .95 and np.mean(a[~on] > 0) < .05 and set(sp[a > 0]) == {55}
# whole build with both joined in
r = subprocess.run([sys.executable, os.path.join(os.path.dirname(__file__), '../build/build_data.py'), '--pbf', PBF, '--out', '/tmp/data_join', '--terrain', 'cache', '--txdot', 'cache', '--cache', C], capture_output=True, text=True); print(r.stdout[-900:], r.stderr[-1500:])
m = json.load(open('/tmp/data_join/data/manifest.json')); assert m['counts'] and m['terrain']
print('ok')
