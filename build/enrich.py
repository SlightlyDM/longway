"""Extra data joined onto the roads: terrain, TxDOT road inventory, coastline."""
import gc, io, json, math, os, time, urllib.parse, urllib.request, zipfile
from concurrent.futures import ThreadPoolExecutor
from multiprocessing import get_context

import numpy as np
from numba import njit
from PIL import Image
from scipy import ndimage

UA = {"User-Agent": "longway-data-build/1.0 (personal hobby project)"}


def get(url, tries=5, timeout=120):
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=timeout) as r:
                return r.read()
        except Exception as ex:
            if getattr(ex, "code", 0) == 404:
                return None
            if i == tries - 1:
                raise
            time.sleep(2 ** i)


# -------------------------------------------------------------------- terrain
TERRAIN = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"


def terrain(lon, lat, z, cache, mode, log):
    """one height grid (quarter meters) covering every road, from the public AWS terrain tiles"""
    n = 1 << z
    s = np.sin(np.radians(lat))
    tx = ((lon + 180) / 360 * n).astype(np.int64)
    ty = ((0.5 - np.log((1 + s) / (1 - s)) / (4 * math.pi)) * n).astype(np.int64)
    x0, y0, x1, y1 = tx.min(), ty.min(), tx.max(), ty.max()
    known = np.zeros((y1 - y0 + 1, x1 - x0 + 1), bool)
    if mode == "none":
        return np.zeros((2, 2), np.int16), float(x0 * 256), float(y0 * 256), known
    dem = np.zeros(((y1 - y0 + 1) * 256, (x1 - x0 + 1) * 256), np.int16)
    known[ty - y0, tx - x0] = True
    # fill in roadless country too, so the hills on the map have no holes
    fill = ndimage.binary_fill_holes(ndimage.binary_closing(np.pad(known, 3), np.ones((3, 3)), iterations=2)[3:-3, 3:-3] | known)
    fy, fx = np.nonzero(fill)
    known[:] = False
    want = (fx + x0) * n + fy + y0
    log(f"  {len(want):,} terrain tiles")
    miss = [0]

    def one(k):
        x, y = int(k // n), int(k % n)
        p = f"{cache}/terrain/{z}/{x}/{y}.png"
        if not os.path.exists(p):
            if mode == "cache":
                miss[0] += 1
                return
            b = get(TERRAIN.format(z=z, x=x, y=y))
            if b is None:
                miss[0] += 1
                return
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, "wb") as f:
                f.write(b)
        a = np.asarray(Image.open(p).convert("RGB"), np.float32)
        h = a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768
        r, c = (y - y0) * 256, (x - x0) * 256
        dem[r:r + 256, c:c + 256] = np.clip(h * 4, -2000, 32000).astype(np.int16)
        known[y - y0, x - x0] = True

    with ThreadPoolExecutor(24) as ex:
        list(ex.map(one, want.tolist()))
    if miss[0]:
        log(f"  WARNING: {miss[0]} terrain tiles missing")
    return dem, float(x0 * 256), float(y0 * 256), known


def peaks(pois, dem, ox, oy, z):
    """gives every peak a height and a zoom to appear at: the more it stands above the land around it, the sooner"""
    out, npx = [], 256.0 * 2 ** z
    for p in pois:
        if p[0] != "peak":
            out.append((*p[:4], 0, 11)); continue
        s = math.sin(math.radians(p[3]))
        x, y = int((p[2] + 180) / 360 * npx - ox), int((.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * npx - oy)
        near = dem[max(0, y - 2):y + 3, max(0, x - 2):x + 3]
        if near.size == 0 or dem.shape[0] < 8:
            out.append((*p[:4], p[4], 11)); continue
        top, wide = float(near.max()) / 4, dem[max(0, y - 60):y + 61:4, max(0, x - 60):x + 61:4]
        ele = p[4] if p[4] and abs(p[4] - top) < 120 else top        # a height that far off is a typo or in feet
        up = top - float(np.mean(wide)) / 4
        out.append((*p[:4], ele, 8 if up > 300 else 9 if up > 140 else 10 if up > 60 else 11))
    return out


# ----------------------------------------------------------- hills on the map
SHADE = {}
DARK, LIGHT = 14, 9                                    # steps of shadow and of light


def _shade_tile(a):
    z, x, y = a
    d, fx, fy, k = SHADE["d"], SHADE["fx"], SHADE["fy"], SHADE["k"]
    r, c = (y - fy) * 256, (x - fx) * 256
    P = 4
    H, Wd = d.shape
    rr, cc = np.clip(np.arange(r - P, r + 256 + P), 0, H - 1), np.clip(np.arange(c - P, c + 256 + P), 0, Wd - 1)
    e = ndimage.gaussian_filter(d[np.ix_(rr, cc)].astype(np.float32) / 4, .8)
    up = 2 ** (SHADE["z"] - z)                         # which of the original squares each spot came from, and did we have it?
    kr = ((y * 256 + np.arange(-P, 256 + P)) * up + up // 2) // 256 - SHADE["ky"]; kc = ((x * 256 + np.arange(-P, 256 + P)) * up + up // 2) // 256 - SHADE["kx"]
    inside = ((kr >= 0) & (kr < k.shape[0]))[:, None] & ((kc >= 0) & (kc < k.shape[1]))[None]
    ok = k[np.ix_(np.clip(kr, 0, k.shape[0] - 1), np.clip(kc, 0, k.shape[1] - 1))] & inside
    n = 2.0 ** z
    lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (y + .5) / n))))
    px = 40075016.7 / (256 * n) * math.cos(math.radians(lat))
    zf = 2.3 * 1.3 ** (11 - z)                         # slopes flatten out when you zoom away, so lean on them harder
    gy, gx = np.gradient(e, px)
    gx *= zf; gy *= zf
    s = 0
    for az, w in ((315, .6), (270, .2), (0, .2)):      # mostly from the northwest, with a little fill
        t = math.radians(az)
        s = s + w * (1 + (-gx * math.sin(t) + gy * math.cos(t))) / np.sqrt(1 + gx * gx + gy * gy)
    s = s[P:-P, P:-P] - 1
    s = np.where(ndimage.binary_erosion(ok, iterations=3, border_value=1)[P:-P, P:-P], s, 0)
    v = np.where(s < 0, np.clip((-s - .035) / .62, 0, 1) * DARK, -np.clip((s - .045) / .3, 0, 1) * LIGHT)
    q = np.round(v).astype(np.int16)
    if not q.any():
        return z, x, y, 0
    im = Image.fromarray(np.where(q >= 0, q, DARK - q).astype(np.uint8), "P")
    pal = [(16, 32, 26)] * (DARK + 1) + [(255, 255, 250)] * LIGHT
    im.putpalette([v for p in pal for v in p])
    alpha = [round(150 * i / DARK) for i in range(DARK + 1)] + [round(150 * (i + 1) / LIGHT) for i in range(LIGHT)]
    p = f"{SHADE['out']}/shade/{z}/{x}/{y}.png"
    os.makedirs(os.path.dirname(p), exist_ok=True)
    im.save(p, transparency=bytes(alpha), compress_level=9, bits=8)
    return z, x, y, os.path.getsize(p)


def shade(out, dem, known, ox, oy, DZ, workers, log):
    """see-through hill shading, drawn ahead of time so the phone only has to show pictures"""
    lst, size = {}, 0
    d, fx, fy, k = dem, int(ox) // 256, int(oy) // 256, known
    for z in range(DZ, 4, -1):
        SHADE.update(d=d, fx=fx, fy=fy, k=k, kx=int(ox) // 256, ky=int(oy) // 256, z=DZ, out=out)
        jobs = [(z, fx + i, fy + j) for j in range(d.shape[0] // 256) for i in range(d.shape[1] // 256) if z < DZ or k[j, i]]
        gc.collect(); gc.freeze()
        with get_context("fork").Pool(max(1, workers)) as pool:
            for zz, x, y, sz in pool.imap_unordered(_shade_tile, jobs, chunksize=8):
                if sz:
                    lst.setdefault(str(zz), {}).setdefault(str(x), []).append(y); size += sz
        gc.unfreeze()
        if z == 5:
            break
        # halve it for the next zoom out, lined up with that zoom's tiles
        t, l = (fy % 2) * 256, (fx % 2) * 256
        h, w = -(-(d.shape[0] + t) // 512) * 512, -(-(d.shape[1] + l) // 512) * 512
        half = np.zeros((h // 2, w // 2), np.int16)
        for r in range(0, h, 512):                     # a strip at a time to keep memory down
            b = np.zeros((512, w), np.float32)
            s0, s1 = max(0, r - t), min(d.shape[0], r + 512 - t)
            if s1 > s0:
                b[s0 + t - r:s1 + t - r, l:l + d.shape[1]] = d[s0:s1]
            half[r // 2:r // 2 + 256] = b.reshape(256, 2, w // 2, 2).mean((1, 3)).round().astype(np.int16)
        d, fx, fy = half, fx // 2, fy // 2
    for v in lst.values():
        for q in v.values():
            q.sort()
    return lst, size


# ---------------------------------------------------------------------- TxDOT
TXDOT = "https://services.arcgis.com/KTcxiTD9dsQw4r7Z/arcgis/rest/services/TxDOT_Roadway_Inventory/FeatureServer/0/query"


def _q(**kw):
    for i in range(5):
        j = json.loads(get(TXDOT + "?" + urllib.parse.urlencode(kw)) or b'{"error":"empty"}')
        if "error" not in j:
            return j
        time.sleep(3 * 2 ** i)          # busy servers answer with an error inside a normal reply
    raise RuntimeError(j["error"])


def txdot(cache, download, log):
    """every inventoried Texas road as short straight pieces with count, limit and surface"""
    p = f"{cache}/txdot.npz"
    if os.path.exists(p):
        return dict(np.load(p))
    if not download:
        raise RuntimeError("no saved TxDOT file")
    st = _q(where="1=1", f="json", outStatistics=json.dumps([
        {"statisticType": "min", "onStatisticField": "OBJECTID", "outStatisticFieldName": "a"},
        {"statisticType": "max", "onStatisticField": "OBJECTID", "outStatisticFieldName": "b"}]))["features"][0]["attributes"]
    lo, hi = int(st.get("a", st.get("A"))), int(st.get("b", st.get("B")))
    STEP = 2000
    starts = list(range(lo, hi + 1, STEP))
    log(f"  downloading {len(starts):,} pages of TxDOT inventory")
    done, lost = [0], [0]

    def page(s):
        try:
            return page_(s)
        except Exception as ex:
            lost[0] += 1
            log(f"    page {s} failed: {ex!r}")
            if lost[0] > len(starts) * .05:
                raise
            return np.zeros((0, 7))

    def page_(s):
        j = _q(where=f"OBJECTID>={s} AND OBJECTID<{s + STEP} AND (ADT_CUR>0 OR SPD_MAX>0 OR SRF_TYPE>0)",
               outFields="ADT_CUR,SPD_MAX,SRF_TYPE", returnGeometry="true", outSR=4326,
               geometryPrecision=5, maxAllowableOffset=0.00005, f="json")
        rows = []
        for f in j.get("features", []):
            a = f["attributes"]
            v = (a.get("ADT_CUR") or 0, a.get("SPD_MAX") or 0, a.get("SRF_TYPE") or 0)
            for path in (f.get("geometry") or {}).get("paths", []):
                c = np.asarray(path, np.float64)[:, :2]
                if len(c) > 1:
                    rows.append(np.column_stack([c[:-1], c[1:], np.tile(v, (len(c) - 1, 1))]))
        done[0] += 1
        if done[0] % 100 == 0:
            log(f"    {done[0]}/{len(starts)}")
        return np.concatenate(rows) if rows else np.zeros((0, 7))

    with ThreadPoolExecutor(6) as ex:
        a = np.concatenate(list(ex.map(page, starts)))
    if len(a) < 1000:
        raise RuntimeError(f"only {len(a)} pieces came back")
    seg = {"xy": a[:, :4], "aadt": a[:, 4].astype(np.float32), "spd": a[:, 5].astype(np.int16), "srf": a[:, 6].astype(np.int8)}
    os.makedirs(cache, exist_ok=True)
    np.savez_compressed(p, **seg)
    return seg


@njit(cache=True)
def _match(xy, aadt, spd, srf, cell_off, cell_seg, gx0, gy0, gw, gh, G, px, py, pa, R):
    n = len(px)
    oa = np.zeros(n, np.float32); os_ = np.zeros(n, np.int16); of = np.zeros(n, np.int8)
    for i in range(n):
        cx, cy = int((px[i] - gx0) / G), int((py[i] - gy0) / G)
        kx, ky = 111320.0 * math.cos(math.radians(py[i])), 110574.0
        best, bi = R, -1
        for gx in range(max(0, cx - 1), min(gw, cx + 2)):
            for gy in range(max(0, cy - 1), min(gh, cy + 2)):
                c = gx * gh + gy
                for q in range(cell_off[c], cell_off[c + 1]):
                    s = cell_seg[q]
                    ax, ay = (xy[s, 0] - px[i]) * kx, (xy[s, 1] - py[i]) * ky
                    bx, by = (xy[s, 2] - px[i]) * kx, (xy[s, 3] - py[i]) * ky
                    dx, dy = bx - ax, by - ay
                    l2 = dx * dx + dy * dy
                    if l2 <= 0: continue
                    da = abs(math.atan2(dy, dx) - pa[i]) % math.pi
                    da = min(da, math.pi - da)
                    if da > 0.5: continue
                    t = min(1.0, max(0.0, -(ax * dx + ay * dy) / l2))
                    d = math.hypot(ax + t * dx, ay + t * dy) + da * 15.0
                    if d < best: best, bi = d, s
        if bi >= 0:
            oa[i], os_[i], of[i] = aadt[bi], spd[bi], srf[bi]
    return oa, os_, of


def match(seg, W, es, et, ew):
    """nearest inventoried road within 30 m heading the same way"""
    xy = seg["xy"]
    G = 0.01
    gx0, gy0 = xy[:, [0, 2]].min() - G, xy[:, [1, 3]].min() - G
    gw, gh = int((xy[:, [0, 2]].max() - gx0) / G) + 2, int((xy[:, [1, 3]].max() - gy0) / G) + 2
    # put each piece in every cell its box touches (long straight ones cross several)
    ax, bx = np.minimum(xy[:, 0], xy[:, 2]), np.maximum(xy[:, 0], xy[:, 2])
    ay, by = np.minimum(xy[:, 1], xy[:, 3]), np.maximum(xy[:, 1], xy[:, 3])
    cx0, cx1 = ((ax - gx0) / G).astype(int), ((bx - gx0) / G).astype(int)
    cy0, cy1 = ((ay - gy0) / G).astype(int), ((by - gy0) / G).astype(int)
    span = (cx1 - cx0 + 1) * (cy1 - cy0 + 1)
    idx = np.repeat(np.arange(len(xy)), span)
    k = np.arange(len(idx)) - np.repeat(np.cumsum(span) - span, span)
    h = (cy1 - cy0 + 1)[idx]
    cell = (cx0[idx] + k // h) * gh + cy0[idx] + k % h
    o = np.argsort(cell, kind="stable")
    off = np.zeros(gw * gh + 1, np.int64)
    np.add.at(off, cell + 1, 1)
    off = np.cumsum(off)
    m = (es + et) // 2
    m = np.where(m == et, es, m)
    px, py = (W.x[m] + W.x[m + 1]) / 2, (W.y[m] + W.y[m + 1]) / 2
    pa = np.arctan2((W.y[m + 1] - W.y[m]) * 110574.0, (W.x[m + 1] - W.x[m]) * 111320.0 * np.cos(np.radians(py)))
    return _match(xy, seg["aadt"], seg["spd"], seg["srf"], off, idx[o], gx0, gy0, gw, gh, G, px, py, pa, 30.0)


# ---------------------------------------------------------------------- ocean
OCEAN = "https://osmdata.openstreetmap.de/download/water-polygons-split-4326.zip"


def ocean(bbox, cache, log):
    import shapely
    from pyogrio.raw import read
    p = f"{cache}/water-polygons.zip"
    if not os.path.exists(p):
        os.makedirs(cache, exist_ok=True)
        log("  downloading coastline")
        with urllib.request.urlopen(urllib.request.Request(OCEAN, headers=UA), timeout=600) as r, open(p, "wb") as f:
            while b := r.read(1 << 20):
                f.write(b)
    with zipfile.ZipFile(p) as z:
        shp = next(n for n in z.namelist() if n.endswith(".shp"))
        z.extractall(f"{cache}/ocean")
    _, _, g, _ = read(f"{cache}/ocean/{shp}", bbox=tuple(float(v) for v in bbox), columns=[])
    parts = shapely.get_parts(shapely.clip_by_rect(shapely.make_valid(shapely.from_wkb(g)), *bbox))
    return list(parts[(shapely.get_type_id(parts) == 3) & ~shapely.is_empty(parts)])
