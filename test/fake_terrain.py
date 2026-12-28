"""Makes believable made-up mountains for a sample area: python fake_terrain.py <pbf> <cache folder>"""
import math, os, sys
import numpy as np, osmium
from PIL import Image
from scipy import ndimage
pbf, out, Z = sys.argv[1], sys.argv[2], 11
b = osmium.io.Reader(pbf).header().box(); lo0, la0, lo1, la1 = (b.bottom_left.lon, b.bottom_left.lat, b.top_right.lon, b.top_right.lat) if b.valid() else (1.40, 42.42, 1.79, 42.66)
tx = lambda lo: int((lo + 180) / 360 * 2 ** Z); ty = lambda la: int((.5 - math.log((1 + math.sin(math.radians(la))) / (1 - math.sin(math.radians(la)))) / (4 * math.pi)) * 2 ** Z)
x0, x1, y0, y1 = tx(lo0) - 1, tx(lo1) + 1, ty(la1) - 1, ty(la0) + 1; H, W = (y1 - y0 + 1) * 256, (x1 - x0 + 1) * 256; r = np.random.default_rng(4); h = np.zeros((H, W))
for k, a in ((180, 1000), (70, 520), (28, 210), (11, 60)):
    n = ndimage.gaussian_filter(r.standard_normal((H, W)), k, mode='wrap'); n /= n.std(); h += a * (1 - np.abs(np.clip(n, -2, 2)))
h = np.clip(h - h.min() + 700, 0, 3400) + 32768
for x in range(x0, x1 + 1):
    for y in range(y0, y1 + 1):
        q = h[(y - y0) * 256:(y - y0 + 1) * 256, (x - x0) * 256:(x - x0 + 1) * 256]; d = f'{out}/terrain/{Z}/{x}'; os.makedirs(d, exist_ok=True)
        Image.fromarray(np.stack([q // 256, q % 256, (q % 1) * 256], -1).astype(np.uint8)).save(f'{d}/{y}.png')
print((x1 - x0 + 1) * (y1 - y0 + 1), 'tiles')
