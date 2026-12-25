"""Extra data joined onto the roads: terrain, TxDOT road inventory, coastline."""
import io, json, math, os, time, urllib.parse, urllib.request, zipfile
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from numba import njit
from PIL import Image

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
    if mode == "none":
        return np.zeros((2, 2), np.int16), float(x0 * 256), float(y0 * 256)
    dem = np.zeros(((y1 - y0 + 1) * 256, (x1 - x0 + 1) * 256), np.int16)
    want = np.unique(tx * n + ty)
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

    with ThreadPoolExecutor(24) as ex:
        list(ex.map(one, want.tolist()))
    if miss[0]:
        log(f"  WARNING: {miss[0]} terrain tiles missing")
    return dem, float(x0 * 256), float(y0 * 256)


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
