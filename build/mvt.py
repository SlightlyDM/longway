"""Map picture tiles (Mapbox Vector Tile format), written directly so the build needs no extra tools."""
import gc, gzip, math, os
from collections import defaultdict
from multiprocessing import get_context

import numpy as np
import shapely
from numba import njit

EXT = 4096
ZOOMS = range(5, 13)
G = {}          # shared with worker processes through fork


def merc(lon, lat):
    s = np.sin(np.radians(np.clip(lat, -85, 85)))
    return np.column_stack([(np.asarray(lon) + 180) / 360, 0.5 - np.log((1 + s) / (1 - s)) / (4 * math.pi)])


# ------------------------------------------------------------------ protobuf
def vint(n):
    b = bytearray()
    while n > 127:
        b.append(n & 127 | 128)
        n >>= 7
    b.append(n)
    return bytes(b)


def ld(field, data):
    return vint(field << 3 | 2) + vint(len(data)) + data


@njit(cache=True)
def _cmds(xy, part, closed, out):
    """delta-coded MoveTo/LineTo/ClosePath stream; returns bytes used"""
    p = 0
    cx = cy = 0

    def put(v, p):
        while v > 127:
            out[p] = v & 127 | 128
            v >>= 7
            p += 1
        out[p] = v
        return p + 1

    minpts = 4 if closed else 2
    for k in range(len(part) - 1):
        a, b = part[k], part[k + 1]
        # drop repeats after rounding to the tile grid
        n = 0
        lx = ly = -(1 << 30)
        for i in range(a, b):
            if xy[i, 0] != lx or xy[i, 1] != ly:
                lx, ly = xy[i, 0], xy[i, 1]
                xy[a + n, 0], xy[a + n, 1] = lx, ly
                n += 1
        if n < minpts:
            continue
        if closed:
            n -= 1                                  # last point repeats the first
        dx, dy = xy[a, 0] - cx, xy[a, 1] - cy
        p = put(1 << 3 | 1, p)
        p = put((dx << 1) ^ (dx >> 31), p); p = put((dy << 1) ^ (dy >> 31), p)
        cx, cy = xy[a, 0], xy[a, 1]
        p = put((n - 1) << 3 | 2, p)
        for i in range(a + 1, a + n):
            dx, dy = xy[i, 0] - cx, xy[i, 1] - cy
            p = put((dx << 1) ^ (dx >> 31), p); p = put((dy << 1) ^ (dy >> 31), p)
            cx, cy = xy[i, 0], xy[i, 1]
        if closed:
            p = put(15, p)
    return p


def geom_bytes(geoms, ox, oy, closed):
    """shapely lines or polygons (0..1 mercator scaled to the zoom) -> command bytes"""
    if closed:
        rings, _ = shapely.get_rings(geoms, return_index=True)
        parts = rings
    else:
        parts = geoms
    if len(parts) == 0:
        return b""
    c, idx = shapely.get_coordinates(parts, return_index=True)
    if len(c) == 0:
        return b""
    off = np.searchsorted(idx, np.arange(len(parts) + 1))
    xy = np.round((c - (ox, oy)) * EXT).astype(np.int32)
    out = np.empty(len(xy) * 10 + len(parts) * 12 + 16, np.uint8)
    return out[:_cmds(xy, off.astype(np.int64), closed, out)].tobytes()


class Layer:
    def __init__(self, name):
        self.name, self.keys, self.vals, self.feats = name, {}, {}, []

    def add(self, typ, geom, props):
        if not geom:
            return
        tags = b""
        for k, v in props.items():
            if v is None or v == "":
                continue
            ki = self.keys.setdefault(k, len(self.keys))
            vi = self.vals.setdefault((type(v), v), len(self.vals))
            tags += vint(ki) + vint(vi)
        self.feats.append(ld(2, (ld(2, tags) if tags else b"") + b"\x18" + vint(typ) + ld(4, geom)))

    def bytes(self):
        if not self.feats:
            return b""
        b = b"\x78\x02" + ld(1, self.name.encode()) + b"".join(self.feats)
        b += b"".join(ld(3, k.encode()) for k in self.keys)
        for t, v in self.vals:
            b += ld(4, ld(1, v.encode()) if t is str else b"\x28" + vint(int(v)))
        return ld(3, b + b"\x28" + vint(EXT))


def point(x, y, ox, oy):
    dx, dy = int(round((x - ox) * EXT)), int(round((y - oy) * EXT))
    z = lambda v: vint((v << 1) ^ (v >> 31))
    return vint(9) + z(dx) + z(dy)


# ------------------------------------------------------------------- content
def road_shown(z, cls, link, fun, unp):
    base = np.array([5, 5, 7, 8, 9, 11, 12, 12, 9])[cls]
    ok = base <= z
    ok &= ~(link & (z < 11))
    if z >= 8:                       # a great little road deserves to show up early
        ok |= (fun >= 45) & (cls <= 6)
    return ok


def do_tile(a):
    z, x, y = a
    out = b""
    for name, geoms, tree, props in G["poly"]:
        q = tree.query(shapely.box(x - .02, y - .02, x + 1.02, y + 1.02))
        if len(q) == 0:
            continue
        g = geoms[np.sort(q)]
        try:
            g = shapely.clip_by_rect(g, x - .02, y - .02, x + 1.02, y + 1.02)
        except shapely.errors.GEOSException:
            g = shapely.intersection(shapely.make_valid(g), shapely.box(x - .02, y - .02, x + 1.02, y + 1.02))
        g = shapely.get_parts(g)
        g = g[(shapely.get_type_id(g) == 3) & ~shapely.is_empty(g)]
        if len(g):
            g = shapely.orient_polygons(g, exterior_cw=False)
            L = Layer(name)
            L.add(3, geom_bytes(g, x, y, True), {})
            out += L.bytes()
    if G["river"] is not None:
        geoms, tree, kinds = G["river"]
        q = np.sort(tree.query(shapely.box(x - .02, y - .02, x + 1.02, y + 1.02)))
        L = Layer("river")
        for k in (0, 1):
            qq = q[kinds[q] == k]
            if len(qq):
                g = shapely.get_parts(shapely.clip_by_rect(geoms[qq], x - .02, y - .02, x + 1.02, y + 1.02))
                L.add(2, geom_bytes(g[shapely.get_type_id(g) == 1], x, y, False), {"k": k})
        out += L.bytes()
    geoms, tree, attr, labels = G["road"]
    q = tree.query(shapely.box(x - .02, y - .02, x + 1.02, y + 1.02))
    if len(q):
        q = np.sort(q)
        L = Layer("road")
        g = shapely.clip_by_rect(geoms[q], x - .02, y - .02, x + 1.02, y + 1.02)
        groups = defaultdict(list)
        for i, k in enumerate(map(tuple, attr[q].tolist())):
            groups[k].append(i)
        for (c, lab, f, u, l), ii in sorted(groups.items(), key=lambda t: -t[0][0]):
            p = shapely.get_parts(g[ii])
            p = p[shapely.get_type_id(p) == 1]
            rf, nm = labels[lab]
            pr = {"c": c, "f": f}
            if z >= 9 and not l:
                pr["r"] = rf
                if z >= 12 or not rf:
                    pr["n"] = nm
            if u: pr["u"] = 1
            if l: pr["l"] = 1
            L.add(2, geom_bytes(p, x, y, False), pr)
        out += L.bytes()
    for name, xy, props in G["pts"]:
        m = np.flatnonzero((xy[:, 0] >= x) & (xy[:, 0] < x + 1) & (xy[:, 1] >= y) & (xy[:, 1] < y + 1))
        if len(m):
            L = Layer(name)
            for i in m:
                L.add(1, point(xy[i, 0], xy[i, 1], x, y), props[i])
            out += L.bytes()
    if not out:
        return z, x, y, 0
    p = f"{G['out']}/map/{z}/{x}/{y}.pbf"
    os.makedirs(os.path.dirname(p), exist_ok=True)
    b = gzip.compress(out, 9, mtime=0)
    with open(p, "wb") as f:
        f.write(b)
    return z, x, y, len(b)


PLACE_Z = {"city": 5, "town": 8, "village": 10, "hamlet": 11, "suburb": 11, "neighbourhood": 12, "locality": 12,
           "park": 9, "lake": 9}


def build(out, W, es, et, ew, eoff, cls, flg, lev, keep, areas, places, area_names, pois, bbox, workers, log):
    from build_data import F_LINK, F_UNPAVED
    labels, lut = [], {}
    wl = np.zeros(len(W.id), np.int64)
    for i in range(len(W.id)):
        k = (W.rf[i], W.name[i])
        if k not in lut:
            lut[k] = len(labels); labels.append(k)
        wl[i] = lut[k]
    # join neighboring segments of the same road that score alike
    unp, lnk = (flg & F_UNPAVED) > 0, (flg & F_LINK) > 0
    new = np.ones(len(es), bool)
    new[1:] = (ew[1:] != ew[:-1]) | (lev[1:] != lev[:-1]) | (keep[1:] != keep[:-1])
    a = np.flatnonzero(new)
    b = np.append(a[1:], len(es)) - 1
    k = keep[a]
    a, b = a[k], b[k]
    s, t = es[a], et[b]
    n = t - s + 1
    pos = np.repeat(s - np.concatenate([[0], np.cumsum(n)[:-1]]), n) + np.arange(n.sum())
    M = merc(W.x, W.y)
    lines = shapely.linestrings(M[pos], indices=np.repeat(np.arange(len(a)), n))
    attr = np.column_stack([cls[a], wl[ew[a]], lev[a], unp[a], lnk[a]]).astype(np.int64)

    def to_merc(gs):
        return shapely.transform(np.array(gs, dtype=object), lambda c: merc(c[:, 0], c[:, 1])) if len(gs) else np.array([], dtype=object)

    polys = {k: to_merc(areas[k]) for k in ("built", "green", "park", "water")}
    parea = {k: shapely.area(v) for k, v in polys.items()}
    river = to_merc([r[0] for r in areas["river"]])
    rkind = np.array([0 if r[1] == "river" else 1 for r in areas["river"]])
    pl = places + area_names
    pxy = merc(np.array([p[2] for p in pl]), np.array([p[3] for p in pl])) if pl else np.zeros((0, 2))
    oxy = merc(np.array([p[2] for p in pois]), np.array([p[3] for p in pois])) if pois else np.zeros((0, 2))
    done, size = defaultdict(list), 0
    ctx = get_context("fork")
    del M, pos, new, a, b, s, t, n, k
    for z in ZOOMS:
        N = 2.0 ** z
        G.clear()
        tol = (1.2 if z == 12 else 3.0) / EXT
        m = road_shown(z, attr[:, 0], attr[:, 4] > 0, attr[:, 2], attr[:, 3])
        sc = lambda g: shapely.simplify(shapely.transform(g, lambda c: c * N), tol)
        rg = sc(lines[m])
        G["road"] = (rg, shapely.STRtree(rg), attr[m], labels)
        G["poly"] = []
        for kname in ("built", "green", "park", "water"):
            if kname == "built" and z < 9 or kname == "green" and z < 8:
                continue
            ok = parea[kname] * N * N > (6e-5 if z < 12 else 1.5e-5)
            if ok.any():
                g = sc(polys[kname][ok])
                g = g[~shapely.is_empty(g)]
                G["poly"].append((kname, g, shapely.STRtree(g), None))
        G["river"] = None
        if z >= 9 and len(river):
            rm = (rkind == 0) if z < 11 else np.ones(len(rkind), bool)
            g = sc(river[rm])
            G["river"] = (g, shapely.STRtree(g), rkind[rm])
        pp = [i for i, p in enumerate(pl) if z >= PLACE_Z.get(p[1], 12) and (p[1] != "city" or z >= 7 or p[4] > 150000)]
        G["pts"] = [("place", pxy[pp] * N, [{"n": pl[i][0], "k": pl[i][1], "p": int(max(0, 10 * math.log10(pl[i][4] + 1)))} for i in pp])]
        oo = [i for i, p in enumerate(pois) if z >= p[5]]
        if oo:
            G["pts"].append(("poi", oxy[oo] * N, [{"k": pois[i][0], "n": pois[i][1], **({"e": max(0, round(pois[i][4] * 3.28084))} if pois[i][4] > 0 else {})} for i in oo]))
        G["out"] = out
        c = merc(np.array([bbox[0], bbox[2]]), np.array([bbox[3], bbox[1]])) * N
        jobs = [(z, x, y) for x in range(int(c[0, 0]), int(c[1, 0]) + 1) for y in range(int(c[0, 1]), int(c[1, 1]) + 1)]
        def tally(res):
            n = 0
            for zz, x, y, sz in res:
                if sz:
                    done[z].append(f"{x}/{y}"); n += sz
            return n
        if len(jobs) < 40 or workers < 2:
            size += tally(map(do_tile, jobs))
        else:
            gc.collect(); gc.freeze()              # keeps the workers from copying shared memory
            with ctx.Pool(workers) as pool:
                size += tally(pool.imap_unordered(do_tile, jobs, chunksize=16))
            gc.unfreeze()
        log(f"  zoom {z}: {len(done[z]):,}")
    # compact listing: {zoom: {x: [y, ...]}}
    lst = {}
    for z, v in done.items():
        d = defaultdict(list)
        for q in v:
            x, y = q.split("/"); d[x].append(int(y))
        lst[str(z)] = {x: sorted(ys) for x, ys in d.items()}
    return {z: Tiles(v) for z, v in lst.items()}, size


class Tiles(dict):
    """dict of column -> rows whose length is the number of tiles"""
    def __len__(self):
        return sum(len(v) for v in self.values())
