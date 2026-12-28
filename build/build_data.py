#!/usr/bin/env python3
"""
Long Way: road data builder.

Reads an OpenStreetMap extract, scores every drivable road for how enjoyable it
is, and writes three things the phone app uses:

  data/g1/{x}/{y}.bin   through roads, z10 blocks (used for the whole trip)
  data/g2/{x}/{y}.bin   neighborhood streets and dead ends, z11 blocks
                        (only loaded near the start, finish and your position)
  data/map/{z}/{x}/{y}.pbf   map picture tiles
  data/places.json, data/manifest.json

Every score is stored per road segment as separate ingredients (curves, hills,
quiet, scenery) so the app can re-weight them on the phone.
"""
import argparse, gc, gzip, json, math, os, re, sys, time
from array import array
from collections import defaultdict

import numpy as np
import osmium
import shapely
from numba import njit
from PIL import Image, ImageDraw
from scipy import ndimage
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

import enrich
import mvt

T0 = time.time()


def log(*a):
    print(f"[{time.time() - T0:7.1f}s]", *a, flush=True)


# ---------------------------------------------------------------- road classes
CLS = {
    "motorway": 0, "motorway_link": 0, "trunk": 1, "trunk_link": 1,
    "primary": 2, "primary_link": 2, "secondary": 3, "secondary_link": 3,
    "tertiary": 4, "tertiary_link": 4, "unclassified": 5, "residential": 6,
    "living_street": 7,
}
FERRY = 8
# default speed limit in mph when nothing is posted: (rural, urban)
DEF_SPEED = np.array([[70, 65], [65, 55], [60, 45], [60, 40], [55, 35],
                      [45, 30], [35, 30], [15, 15], [10, 10]], np.float32)
# default daily traffic when there is no count: (rural, urban)
DEF_AADT = np.array([[40000, 120000], [14000, 45000], [6000, 25000],
                     [2200, 14000], [800, 7000], [200, 2500], [150, 900],
                     [100, 400], [100, 100]], np.float32)
F_ONEWAY, F_LINK, F_TOLL, F_ROUNDABOUT, F_UNPAVED, F_SURFUNK, F_URBAN, F_COUNT, F_FORD, F_BRIDGE, F_POSTED, F_FRONT = (
    1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048)
K_SIGNAL, K_STOP, K_YIELD, K_RAIL, K_CATTLE, K_ALLWAY = 1, 2, 3, 4, 5, 6
FRONTAGE = re.compile(r"\b(frontage|feeder|service|access)\s+(road|rd)\b", re.I)

UNPAVED = {"unpaved", "gravel", "dirt", "ground", "earth", "sand", "fine_gravel",
           "compacted", "grass", "mud", "rock", "pebblestone", "clay", "caliche"}
PAVED = {"paved", "asphalt", "concrete", "chipseal", "concrete:plates",
         "concrete:lanes", "paving_stones", "bricks", "brick", "sett"}


def parse_speed(v, default_kmh):
    """posted limit to mph; 0 when missing or not a number"""
    if not v:
        return 0
    m = re.match(r"\s*(\d+)\s*(mph)?", v)
    if not m:
        return 0
    n = int(m.group(1))
    if m.group(2):
        return n
    return int(round(n / 1.609)) if default_kmh else n


def clean_ref(ref):
    """'FM 1488;TX 249' style refs; keep at most two"""
    if not ref:
        return ""
    parts = [p.strip() for p in ref.split(";") if p.strip()]
    return " / ".join(parts[:2])


# --------------------------------------------------------------------- reading
class Ways:
    pass


def read_ways(path, kmh):
    ref, lon, lat = array("q"), array("i"), array("i")
    off = array("q", [0])
    wid, cls, flg, spd, lanes = array("q"), array("b"), array("i"), array("h"), array("b")
    names, refs, scenic = [], [], array("b")
    ti = osmium.filter.TagFilter(*[("highway", k) for k in CLS], ("route", "ferry"))
    fp = osmium.FileProcessor(path, osmium.osm.NODE | osmium.osm.WAY).with_locations().with_filter(ti)
    for w in fp:
        if not w.is_way():
            continue
        t = w.tags
        hw = t.get("highway")
        mv = t.get("motor_vehicle") or t.get("motorcar") or t.get("vehicle")
        acc = t.get("access")
        if mv in ("no", "private", "agricultural", "forestry"):
            continue
        if acc in ("no", "private", "agricultural", "forestry", "military") and mv not in ("yes", "permissive", "designated"):
            continue
        if t.get("area") == "yes":
            continue
        f = 0
        if hw in CLS:
            c = CLS[hw]
            if hw.endswith("_link"):
                f |= F_LINK
        elif t.get("route") == "ferry":
            c = FERRY
        else:
            continue
        ow = t.get("oneway")
        rab = t.get("junction") in ("roundabout", "circular")
        rev = ow in ("-1", "reverse")
        if ow in ("yes", "true", "1") or rev or rab or (hw == "motorway" and ow != "no"):
            f |= F_ONEWAY
        if rab:
            f |= F_ROUNDABOUT
        if t.get("toll") in ("yes", "true"):
            f |= F_TOLL
        s = t.get("surface")
        if s in UNPAVED or t.get("tracktype") in ("grade3", "grade4", "grade5"):
            f |= F_UNPAVED
        elif s not in PAVED:
            f |= F_SURFUNK
        if t.get("ford") in ("yes", "stream"):
            f |= F_FORD
        if t.get("bridge", "no") != "no" or t.get("tunnel", "no") != "no":
            f |= F_BRIDGE
        pr, px, py = [], [], []
        for n in w.nodes:
            loc = n.location
            if loc.valid():
                pr.append(n.ref); px.append(loc.x); py.append(loc.y)
        if len(pr) < 2:
            continue
        if rev:
            pr.reverse(); px.reverse(); py.reverse()
        ref.extend(pr); lon.extend(px); lat.extend(py)
        off.append(len(ref))
        wid.append(w.id); cls.append(c); flg.append(f)
        spd.append(min(85, parse_speed(t.get("maxspeed"), kmh)))
        try:
            lanes.append(max(0, min(12, int(t.get("lanes", "0")))))
        except ValueError:
            lanes.append(0)
        nm = t.get("name") or ""
        if FRONTAGE.search(nm):
            flg[-1] |= F_FRONT
        if hw and hw.endswith("_link") and not nm:
            d = t.get("destination:ref") or t.get("destination")
            nm = ("toward " + d.split(";")[0]) if d else ""
        names.append(nm); refs.append(clean_ref(t.get("ref")))
        scenic.append(1 if t.get("scenic") == "yes" else 0)
    W = Ways()
    W.ref = np.frombuffer(ref, np.int64); W.x = np.frombuffer(lon, np.int32) / 1e7; W.y = np.frombuffer(lat, np.int32) / 1e7
    W.off = np.frombuffer(off, np.int64); W.id = np.frombuffer(wid, np.int64)
    W.cls = np.frombuffer(cls, np.int8).copy(); W.flg = np.frombuffer(flg, np.int32).copy()
    W.spd = np.frombuffer(spd, np.int16).copy(); W.lanes = np.frombuffer(lanes, np.int8).copy()
    W.scenic = np.frombuffer(scenic, np.int8).copy()
    W.name, W.rf = names, refs
    return W


def read_points_and_rules(path):
    """signals, signs, crossings, towns, fuel, viewpoints, peaks and turn restrictions"""
    ctl, places, pois, rules = [], [], [], []           # ctl: node id, kind, direction (1 with the way, 2 against, 0 not said)
    flt = osmium.filter.KeyFilter("highway", "place", "amenity", "tourism", "restriction", "natural", "railway", "barrier")
    for o in osmium.FileProcessor(path, osmium.osm.NODE | osmium.osm.RELATION).with_filter(flt):
        t = o.tags
        if o.is_node():
            hw = t.get("highway")
            kind = (K_SIGNAL if hw == "traffic_signals" else (K_ALLWAY if t.get("stop") == "all" else K_STOP) if hw == "stop" else K_YIELD if hw == "give_way"
                    else K_RAIL if t.get("railway") == "level_crossing" else K_CATTLE if t.get("barrier") == "cattle_grid" else 0)
            if kind:
                d = t.get("traffic_signals:direction") or t.get("direction") or ""
                ctl.append((o.id, kind, 1 if d == "forward" else 2 if d == "backward" else 0))
            pl = t.get("place")
            nm = t.get("name")
            if pl in ("city", "town", "village", "hamlet", "suburb", "neighbourhood", "locality") and nm:
                try:
                    pop = int(re.sub(r"\D", "", t.get("population", "0")) or 0)
                except ValueError:
                    pop = 0
                places.append((nm, pl, round(o.location.lon, 5), round(o.location.lat, 5), pop))
            elif t.get("amenity") == "fuel":
                pois.append(("fuel", nm or t.get("brand") or "Gas", o.location.lon, o.location.lat))
            elif t.get("tourism") == "viewpoint":
                pois.append(("view", nm or "Viewpoint", o.location.lon, o.location.lat))
            elif t.get("natural") in ("peak", "saddle") and nm:
                m = re.match(r"\s*(\d+(?:\.\d+)?)\s*(ft|')?", t.get("ele") or "")
                pois.append(("peak", nm, o.location.lon, o.location.lat, float(m.group(1)) * (.3048 if m.group(2) else 1) if m else 0))
        elif o.is_relation() and t.get("type") == "restriction":
            r = t.get("restriction") or t.get("restriction:motorcar")
            if not r or "motorcar" in (t.get("except") or ""):
                continue
            a = b = v = None
            for m in o.members:
                if m.role == "from" and m.type == "w": a = m.ref
                elif m.role == "to" and m.type == "w": b = m.ref
                elif m.role == "via" and m.type == "n": v = m.ref
            if a and b and v:
                rules.append((a, v, b, 1 if r.startswith("only") else 0))
    return ctl, places, pois, rules


GREEN_NAT = {"wood", "scrub", "heath", "wetland", "cliff"}


def read_areas(path):
    """water, green space and built-up land as shapely polygons"""
    out = {"water": [], "green": [], "park": [], "built": [], "river": []}
    names = []
    wkb = osmium.geom.WKBFactory()
    flt = osmium.filter.KeyFilter("natural", "landuse", "leisure", "boundary", "water")
    skipped = 0
    for o in osmium.FileProcessor(path).with_areas(flt).with_filter(osmium.filter.EntityFilter(osmium.osm.AREA)).with_filter(flt):
        t = o.tags
        nat, lu, le, bd = t.get("natural"), t.get("landuse"), t.get("leisure"), t.get("boundary")
        kind = None
        if nat == "water" or lu == "reservoir":
            kind = "water"
        elif nat in GREEN_NAT or lu == "forest":
            kind = "green"
        elif le in ("park", "nature_reserve") or bd in ("national_park", "protected_area"):
            kind = "park"
        elif lu in ("residential", "commercial", "industrial", "retail"):
            kind = "built"
        if not kind:
            continue
        try:
            g = shapely.from_wkb(bytes.fromhex(wkb.create_multipolygon(o)))
        except Exception:
            skipped += 1
            continue
        out[kind].append(g)
        nm = t.get("name")
        if kind == "park" and nm and re.search(r"State Park|National|State Forest|Natural Area|State Historic", nm):
            c = g.centroid
            names.append((nm, "park", round(c.x, 5), round(c.y, 5), 0))
        elif kind == "water" and nm and g.area > 2e-4:
            c = g.representative_point()
            names.append((nm, "lake", round(c.x, 5), round(c.y, 5), 0))
    if skipped:
        log(f"  skipped {skipped} broken shapes")
    rf = osmium.filter.TagFilter(("waterway", "river"), ("waterway", "stream"), ("waterway", "canal"))
    lines = osmium.geom.WKBFactory()
    for w in osmium.FileProcessor(path, osmium.osm.NODE | osmium.osm.WAY).with_locations().with_filter(rf):
        if w.is_way() and w.tags.get("tunnel", "no") == "no":
            try:
                out["river"].append((shapely.from_wkb(bytes.fromhex(lines.create_linestring(w))), w.tags.get("waterway")))
            except Exception:
                pass
    return out, names


# ---------------------------------------------------------- per-segment scoring
@njit(cache=True)
def bilinear(dem, ox, oy, px, py):
    fx, fy = px - ox - 0.5, py - oy - 0.5
    ix, iy = int(math.floor(fx)), int(math.floor(fy))
    if ix < 0 or iy < 0 or ix + 1 >= dem.shape[1] or iy + 1 >= dem.shape[0]:
        return 0.0
    dx, dy = fx - ix, fy - iy
    return ((dem[iy, ix] * (1 - dx) + dem[iy, ix + 1] * dx) * (1 - dy)
            + (dem[iy + 1, ix] * (1 - dx) + dem[iy + 1, ix + 1] * dx) * dy) * 0.25


@njit(cache=True)
def score_ways(off, X, Y, vlim, bridge, eoff, es, et, dem, ox, oy, demz,
               land, lx, ly, lres):
    """
    Walks every road in 15 m steps.
      curve: how much of the road asks for real cornering at its own speed limit.
             A bend counts by v^2 / radius, so a 60 mph sweeper beats a 25 mph
             cul-de-sac, which is the "speed times curviness" rule.
      hill:  average steepness.
      scene: share of the way next to woods, parks or water, away from buildings.
    """
    ne = len(es)
    L = np.zeros(ne, np.float32); T = np.zeros(ne, np.float32)
    C = np.zeros(ne, np.float32); H = np.zeros(ne, np.float32); S = np.zeros(ne, np.float32)
    U = np.zeros(ne, np.float32)
    up = np.zeros(ne, np.float32); dn = np.zeros(ne, np.float32)
    STEP = 15.0
    npx = 256.0 * 2.0 ** demz
    for w in range(len(off) - 1):
        a, b = off[w], off[w + 1]
        n = b - a
        lat0 = Y[a]
        kx, ky = 111320.0 * math.cos(math.radians(lat0)), 110574.0
        d = np.zeros(n)
        for i in range(1, n):
            d[i] = d[i - 1] + math.hypot((X[a + i] - X[a + i - 1]) * kx, (Y[a + i] - Y[a + i - 1]) * ky)
        D = d[n - 1]
        m = max(2, int(D / STEP) + 1)
        ds = D / (m - 1) if D > 0 else 1.0
        sx = np.zeros(m); sy = np.zeros(m)
        j = 0
        for i in range(m):
            s = i * ds
            while j < n - 2 and d[j + 1] < s:
                j += 1
            seg = d[j + 1] - d[j]
            r = (s - d[j]) / seg if seg > 0 else 0.0
            r = min(1.0, max(0.0, r))
            sx[i] = X[a + j] + (X[a + j + 1] - X[a + j]) * r
            sy[i] = Y[a + j] + (Y[a + j + 1] - Y[a + j]) * r
        v = vlim[w] * 0.44704
        h = max(1, int(round(min(60.0, max(25.0, v * 2.0)) / ds)))
        e = np.zeros(m); inv = np.zeros(m)
        for i in range(m):
            hh = min(h, i, m - 1 - i)
            kappa = 0.0
            if hh >= 1 and hh * ds >= 12.0:
                a1 = math.atan2((sy[i] - sy[i - hh]) * ky, (sx[i] - sx[i - hh]) * kx)
                a2 = math.atan2((sy[i + hh] - sy[i]) * ky, (sx[i + hh] - sx[i]) * kx)
                da = a2 - a1
                if da > math.pi: da -= 2 * math.pi
                if da < -math.pi: da += 2 * math.pi
                kappa = abs(da) / (hh * ds)
            lat_acc = v * v * kappa
            e[i] = min(1.0, max(0.0, (lat_acc - 0.8) / 3.2))
            vc = math.sqrt(3.2 / kappa) if kappa > 1e-6 else 1e3
            inv[i] = 1.0 / max(3.5, min(v * 0.97, vc))
        # blend each spot with its surroundings (+-250 m) so one lone bend on a
        # straight road doesn't look like a great road
        ce = np.zeros(m + 1)
        for i in range(m):
            ce[i + 1] = ce[i] + e[i]
        k = max(1, int(250.0 / ds))
        el = np.zeros(m); ld = np.zeros(m, np.uint8)
        for i in range(m):
            wx = (sx[i] + 180.0) / 360.0 * npx
            sl = math.sin(math.radians(sy[i]))
            wy = (0.5 - math.log((1 + sl) / (1 - sl)) / (4 * math.pi)) * npx
            el[i] = bilinear(dem, ox, oy, wx, wy)
            gx, gy = int((sx[i] - lx) / lres), int((ly - sy[i]) / lres)
            if 0 <= gx < land.shape[1] and 0 <= gy < land.shape[0]:
                ld[i] = land[gy, gx]
        if bridge[w]:                       # terrain under a bridge is not the road
            for i in range(m):
                el[i] = el[0] + (el[m - 1] - el[0]) * i / (m - 1)
        q = max(1, int(60.0 / ds))
        cel = np.zeros(m + 1)
        for i in range(m):
            cel[i + 1] = cel[i] + el[i]
        se = np.zeros(m); sl2 = np.zeros(m)     # second one is smoother: climb totals add up every wiggle
        for i in range(m):
            i0, i1 = max(0, i - q), min(m, i + q + 1)
            se[i] = (cel[i1] - cel[i0]) / (i1 - i0)
            i0, i1 = max(0, i - 3 * q), min(m, i + 3 * q + 1)
            sl2[i] = (cel[i1] - cel[i0]) / (i1 - i0)
        for g in range(eoff[w], eoff[w + 1]):
            d0, d1 = d[es[g] - a], d[et[g] - a]
            L[g] = d1 - d0
            i0 = min(m - 1, int(d0 / ds)); i1 = min(m - 1, max(i0 + 1, int(round(d1 / ds))))
            c = t = hl = sc = ub = u = dd = 0.0
            cnt = 0
            for i in range(i0, i1 + 1):
                w0, w1 = max(0, i - k), min(m, i + k + 1)
                c += 0.4 * e[i] + 0.6 * (ce[w1] - ce[w0]) / (w1 - w0)
                t += inv[i]
                f = ld[i]
                built = 1.0 if f & 1 else 0.0
                sc += (1.0 - built) * min(1.0, 0.2 + (0.5 if f & 2 else 0.0) + (0.45 if f & 4 else 0.0))
                ub += built
                if i > i0:
                    hl += abs(se[i] - se[i - 1])
                    dz = sl2[i] - sl2[i - 1]
                    if dz > 0: u += dz
                    else: dd -= dz
                cnt += 1
            C[g] = min(1.0, (c / cnt) / 0.38)
            T[g] = L[g] * t / cnt
            H[g] = min(1.0, max(0.0, hl / max(30.0, (i1 - i0) * ds) - 0.008) / 0.037)
            S[g] = sc / cnt
            U[g] = ub / cnt
            up[g], dn[g] = u, dd
    return L, T, C, H, S, U, up, dn


@njit(cache=True)
def split_edges(off, brk):
    n = 0
    for w in range(len(off) - 1):
        for p in range(off[w] + 1, off[w + 1]):
            if brk[p]:
                n += 1
    es = np.zeros(n, np.int64); et = np.zeros(n, np.int64); ew = np.zeros(n, np.int32)
    eoff = np.zeros(len(off), np.int64)
    k = 0
    for w in range(len(off) - 1):
        s = off[w]
        for p in range(off[w] + 1, off[w + 1]):
            if brk[p]:
                es[k], et[k], ew[k] = s, p, w
                k += 1
                s = p
        eoff[w + 1] = k
    return es, et, ew, eoff


@njit(cache=True)
def prune_dead_ends(a, b, nn):
    """marks roads that go nowhere: strip leaves until none are left"""
    deg = np.zeros(nn, np.int32); xr = np.zeros(nn, np.int64)
    for i in range(len(a)):
        if a[i] == b[i]:
            continue
        deg[a[i]] += 1; deg[b[i]] += 1
        xr[a[i]] ^= i; xr[b[i]] ^= i
    dead = np.zeros(len(a), np.bool_)
    for i in range(len(a)):
        if a[i] == b[i]:
            dead[i] = True
    for n0 in range(nn):
        n = n0
        while deg[n] == 1:
            e = xr[n]
            dead[e] = True
            m = b[e] if a[e] == n else a[e]
            deg[n] = 0
            deg[m] -= 1
            xr[m] ^= e
            n = m
    return dead


def fun_score(C, H, Q, S, mph, cls, flg, sig_km):
    """Default blend. app/fun.js holds the same formula with your own weights."""
    char = 1 - (1 - 0.95 * C) * (1 - 0.55 * H) * (1 - 0.25 * S)
    gate = np.clip((mph - 22) / 23, 0, 1)
    quiet = 1 - 0.65 * (1 - Q)
    k = np.array([.05, .6, .9, 1, 1, 1, .7, .1, 0])[cls]
    k = np.where(flg & F_LINK, k * .2, k)
    k = np.where(flg & F_FRONT, k * .25, k)
    k = np.where((flg & F_URBAN) > 0, k * .75, k)
    k = np.where((flg & F_SURFUNK) > 0, np.where(cls >= 5, k * .85, k), k)
    k = np.where((flg & F_UNPAVED) > 0, k * .7, k)
    return char * gate * quiet * k / (1 + .6 * sig_km)


# -------------------------------------------------------------------- encoding
@njit(cache=True)
def _uv(vals, out):
    p = 0
    for v in vals:
        u = np.uint64(v)
        while u >= np.uint64(128):
            out[p] = np.uint8((u & np.uint64(127)) | np.uint64(128)); p += 1
            u >>= np.uint64(7)
        out[p] = np.uint8(u); p += 1
    return p


def uv(vals):
    v = np.asarray(vals, np.int64)
    out = np.empty(len(v) * 10 + 1, np.uint8)
    return out[:_uv(v, out)].tobytes()


def zz(vals):
    v = np.asarray(vals, np.int64)
    return uv((v << 1) ^ (v >> 63))


def dz(vals):
    v = np.asarray(vals, np.int64)
    return zz(np.diff(v, prepend=0))


def u8(vals):
    return np.asarray(np.clip(vals, 0, 255), np.uint8).tobytes()


def tile_of(lon, lat, z):
    n = 1 << z
    x = np.floor((np.asarray(lon) + 180) / 360 * n).astype(np.int64)
    s = np.sin(np.radians(np.asarray(lat)))
    y = np.floor((0.5 - np.log((1 + s) / (1 - s)) / (4 * math.pi)) * n).astype(np.int64)
    return x, y


def morton(x, y):
    def sp(v):
        v = v.astype(np.uint64) & np.uint64(0xFFFFFFFF)
        for s, m in ((16, 0x0000FFFF0000FFFF), (8, 0x00FF00FF00FF00FF), (4, 0x0F0F0F0F0F0F0F0F),
                     (2, 0x3333333333333333), (1, 0x5555555555555555)):
            v = (v | (v << np.uint64(s))) & np.uint64(m)
        return v
    return sp(x) | (sp(y) << np.uint64(1))


def write_gz(path, raw):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    b = gzip.compress(raw, 9, mtime=0)
    with open(path, "wb") as f:
        f.write(b)
    return len(b)


# ------------------------------------------------------------------------ main
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--pbf", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--region", default="Texas")
    ap.add_argument("--cache", default="cache")
    ap.add_argument("--terrain", choices=["download", "cache", "none"], default="download")
    ap.add_argument("--txdot", choices=["download", "cache", "none"], default="download")
    ap.add_argument("--ocean", choices=["download", "none"], default="none")
    ap.add_argument("--kmh", action="store_true", help="plain maxspeed numbers are km/h (outside the US they are)")
    ap.add_argument("--workers", type=int, default=os.cpu_count())
    A = ap.parse_args()
    out = os.path.join(A.out, "data")
    os.makedirs(out, exist_ok=True)

    log("reading roads")
    # OSM's rule is that a bare number is km/h everywhere, US included
    W = read_ways(A.pbf, True)
    nw = len(W.id)
    log(f"  {nw:,} roads, {len(W.x):,} points")
    log("reading signals, towns, fuel stops, turn rules")
    ctl, places, pois, rules = read_points_and_rules(A.pbf)
    ctl.sort()
    c_id, c_kind, c_dir = (np.array([c[i] for c in ctl], np.int64) for i in range(3))
    signals, stops = c_id[c_kind == K_SIGNAL], c_id[np.isin(c_kind, (K_STOP, K_YIELD, K_ALLWAY))]
    log(f"  {len(ctl):,} signs and crossings: " + ", ".join(f"{sum(c[1] == k for c in ctl):,} {n}" for k, n in ((1, "signals"), (2, "stop signs"), (6, "all-way stops"), (3, "yields"), (4, "rail crossings"), (5, "cattle guards"))))
    log(f"  {len(places):,} places, {len(pois):,} stops of interest, {len(rules):,} turn rules")
    log("reading land and water")
    areas, area_names = read_areas(A.pbf)
    log("  " + ", ".join(f"{len(v):,} {k}" for k, v in areas.items()))
    bbox = (W.x.min() - .02, W.y.min() - .02, W.x.max() + .02, W.y.max() + .02)
    if A.ocean == "download":
        try:
            sea = enrich.ocean(bbox, A.cache, log)
            areas["water"] += sea
            log(f"  plus {len(sea):,} coastal water shapes")
        except Exception as ex:
            log("  WARNING: no coastal water:", ex)

    log("splitting roads at junctions")
    uniq, inv = np.unique(W.ref, return_inverse=True)
    cnt = np.bincount(inv)
    brk = cnt[inv] >= 2
    brk[W.off[:-1]] = True
    brk[W.off[1:] - 1] = True
    es, et, ew, eoff = split_edges(W.off, brk)
    ne = len(es)
    log(f"  {ne:,} segments")

    # built-up detection: mapped landuse plus how dense the small streets are
    log("mapping built-up, green and waterside land")
    RES = 0.001
    gw, gh = int((bbox[2] - bbox[0]) / RES) + 1, int((bbox[3] - bbox[1]) / RES) + 1
    Image.MAX_IMAGE_PIXELS = None

    def raster(geoms):
        im = Image.new("L", (gw, gh), 0)
        dr = ImageDraw.Draw(im)
        for g in geoms:
            for p in (g.geoms if hasattr(g, "geoms") else [g]):
                if p.is_empty:
                    continue
                for ring, val in [(p.exterior, 1)] + [(r, 0) for r in p.interiors]:
                    c = shapely.get_coordinates(ring)
                    xy = np.column_stack(((c[:, 0] - bbox[0]) / RES, (bbox[3] - c[:, 1]) / RES))
                    if len(xy) >= 3:
                        dr.polygon([tuple(q) for q in xy], fill=val, outline=val)
        return np.asarray(im, np.uint8).astype(bool)

    land = np.zeros((gh, gw), np.uint8)
    dens = np.zeros((gh // 5 + 1, gw // 5 + 1), np.float32)
    small = (W.cls[ew] >= 5)
    mx, my = W.x[es], W.y[es]
    segl = np.hypot((W.x[et] - W.x[es]) * 111320 * np.cos(np.radians(W.y[es])), (W.y[et] - W.y[es]) * 110574)
    np.add.at(dens, (((bbox[3] - my[small]) / RES / 5).astype(int), ((mx[small] - bbox[0]) / RES / 5).astype(int)), segl[small])
    dens = ndimage.uniform_filter(dens, 3) / 1000 / (0.5 * 0.5 * 0.95)  # km of small street per km2
    dense = np.repeat(np.repeat(dens > 7.0, 5, 0), 5, 1)[:gh, :gw]
    built = raster(areas["built"])
    land |= (built | dense).astype(np.uint8)
    land |= raster(areas["green"] + areas["park"]).astype(np.uint8) * 2
    water = raster(areas["water"])
    for ln, kind in areas["river"]:
        if kind == "river":
            c = shapely.get_coordinates(ln)
            ix, iy = ((c[:, 0] - bbox[0]) / RES).astype(int), ((bbox[3] - c[:, 1]) / RES).astype(int)
            ok = (ix >= 0) & (iy >= 0) & (ix < gw) & (iy < gh)
            water[iy[ok], ix[ok]] = True
    land |= ndimage.binary_dilation(water, iterations=2).astype(np.uint8) * 4
    del built, dense, water

    urban_mid = np.zeros(ne, bool)
    mid = (es + et) // 2
    ix = np.clip(((W.x[mid] - bbox[0]) / RES).astype(int), 0, gw - 1)
    iy = np.clip(((bbox[3] - W.y[mid]) / RES).astype(int), 0, gh - 1)
    urban_mid = (land[iy, ix] & 1) > 0
    near_streets = dens[iy // 5, ix // 5].copy()               # km of small street per km2 around each segment
    del mid

    # ---- TxDOT traffic counts, posted limits and surface
    seg = None
    aadt = np.zeros(ne, np.float32); tx_spd = np.zeros(ne, np.int16); tx_srf = np.zeros(ne, np.int8)
    if A.txdot != "none":
        try:
            log("matching TxDOT traffic counts")
            seg = enrich.txdot(A.cache, A.txdot == "download", log)
            aadt, tx_spd, tx_srf = enrich.match(seg, W, es, et, ew)
            log(f"  counts on {np.mean(aadt > 0) * 100:.0f}% of segments")
        except Exception as ex:
            log("  WARNING: TxDOT data unavailable, using typical traffic by road type:", repr(ex))

    cls = W.cls[ew].astype(int)
    flg = W.flg[ew].astype(np.int64)
    flg[urban_mid] |= F_URBAN
    urb = urban_mid.astype(int)
    # speed: posted on the map, else TxDOT, else typical for the road type
    way_spd = W.spd.astype(np.float32).copy()
    first = eoff[:-1]
    tx_way = np.zeros(nw, np.float32)
    np.maximum.at(tx_way, ew, tx_spd.astype(np.float32))
    urb_way = np.add.reduceat(urban_mid.astype(np.float32), first) / np.diff(eoff) > .5
    way_spd = np.where(way_spd > 0, way_spd, np.where(tx_way >= 15, tx_way, DEF_SPEED[W.cls, urb_way.astype(int)]))
    # TxDOT lists small roads at the 60 mph statewide default, which nobody drives. Hold untagged ones to
    # something real: 45 for county roads, 30 anywhere streets are packed close enough to be a subdivision
    street = np.add.reduceat(near_streets, first) / np.diff(eoff) > 3.0
    small_cap = np.where(W.cls >= 7, 15, np.where((W.cls == 6) & street, 30, np.where((W.cls == 5) & street, 35, 45)))
    way_spd = np.where((W.cls >= 5) & (W.cls < FERRY) & (W.spd == 0), np.minimum(way_spd, small_cap), way_spd)
    link = (W.flg & F_LINK) > 0
    way_spd = np.where(link & (W.spd == 0), np.minimum(way_spd, 40), way_spd)
    unp = (W.flg & F_UNPAVED) > 0
    way_spd = np.where(unp & (W.spd == 0), np.minimum(way_spd, 35), way_spd)
    flg = np.where((tx_srf >= 12) & ((flg & F_SURFUNK) > 0), (flg | F_UNPAVED) & ~F_SURFUNK, flg)
    flg = np.where((tx_srf > 0) & (tx_srf < 12), flg & ~F_SURFUNK, flg)
    flg = np.where((cls <= 4), flg & ~F_SURFUNK, flg)          # state and FM roads are paved
    flg[aadt > 0] |= F_COUNT
    flg[(W.spd[ew] > 0) | ((tx_way[ew] >= 15) & (cls <= 4))] |= F_POSTED
    aadt = np.where(aadt > 0, aadt, DEF_AADT[cls, urb])

    log("loading terrain")
    DZ = 11
    dem, ox, oy, known = enrich.terrain(W.x, W.y, DZ, A.cache, A.terrain, log)
    pois = enrich.peaks(pois, dem, ox, oy, DZ)

    log("scoring curves, hills and scenery")
    L, T, C, H, S, U, up, dn = score_ways(
        W.off, W.x, W.y, way_spd.astype(np.float64), (W.flg & F_BRIDGE) > 0, eoff, es, et,
        dem, ox, oy, DZ, land, bbox[0], bbox[3], RES)
    mph = way_spd[ew]
    S = np.minimum(1, S + .3 * W.scenic[ew])
    lanes = np.where(W.lanes[ew] > 0, W.lanes[ew], np.array([4, 4, 2, 2, 2, 2, 2, 2, 2])[cls]).astype(np.float32)
    per_lane = aadt / np.maximum(1, lanes) * 2
    Q = np.clip(1 - (np.log10(np.maximum(per_lane, 1)) - math.log10(300)) / (math.log10(20000) - math.log10(300)), 0, 1)
    # signals and stop signs along each segment
    sig, stp = np.isin(W.ref, signals), np.isin(W.ref, stops)
    cs, cp = np.concatenate([[0], np.cumsum(sig)]), np.concatenate([[0], np.cumsum(stp)])
    nsig = (cs[et] - cs[es]).astype(np.float32)               # start-inclusive, end-exclusive
    nstp = (cp[et] - cp[es]).astype(np.float32)
    sig_km = np.minimum(nsig * 1000 / np.maximum(L, 400), 4)
    fric = np.array([1, 1, 1.02, 1.03, 1.05, 1.08, 1.2, 1.5, 1])[cls] * np.where(urban_mid & (cls > 0), 1.12, 1)
    T = T * fric + nstp * 4 + (nsig - sig[es]) * 9            # junction signals are added by the router
    fer = cls == FERRY
    T = np.where(fer, L / 4.5 + 900, T)
    F = fun_score(C, H, Q, S, mph, cls, flg, sig_km)
    F[fer] = 0

    log("finding through roads")
    na, nb = inv[es], inv[et]
    used = np.unique(np.concatenate([na, nb]))
    nid = np.full(len(uniq), -1, np.int64); nid[used] = np.arange(len(used))
    na, nb = nid[na], nid[nb]
    nn = len(used)
    npos = np.zeros(len(uniq), np.int64); npos[inv] = np.arange(len(inv)); npos = npos[used]
    nlon = np.round(W.x[npos] * 1e6).astype(np.int64); nlat = np.round(W.y[npos] * 1e6).astype(np.int64)
    ncomp, comp = connected_components(coo_matrix((np.ones(ne), (na, nb)), (nn, nn)), directed=False)
    csize = np.bincount(comp[na], minlength=ncomp)
    keep = csize[comp[na]] >= max(20, min(400, csize.max() // 20))
    log(f"  dropping {np.sum(~keep):,} segments cut off from the network")
    dead = prune_dead_ends(na, nb, nn)
    lay2 = dead | ((cls >= 6) & urban_mid)
    log(f"  {np.sum(keep & ~lay2):,} through, {np.sum(keep & lay2):,} local")

    # node extras: signal / stop flags and height
    nflag = np.zeros(nn, np.uint8)
    nflag[nid[inv[sig & (nid[inv] >= 0)]]] |= 1
    nflag[nid[inv[stp & (nid[inv] >= 0)]]] |= 2
    log("placing signs and signals")
    deg = np.bincount(np.concatenate([na, nb]), minlength=nn)
    x_seg, x_kind, x_dir, x_at = controls(W, es, et, eoff, L, c_id, c_kind, c_dir, deg, nid, inv, nflag)
    log(f"  {len(x_seg):,} along roads, {np.sum(nflag > 0):,} at junctions")
    log("sampling height along roads")
    h_off, h_z = heights(W.off, W.x, W.y, (W.flg & F_BRIDGE) > 0, es, et, ew, L, dem, ox, oy, DZ)
    npx = 256.0 * 2 ** DZ
    wx = (nlon / 1e6 + 180) / 360 * npx
    sl = np.sin(np.radians(nlat / 1e6))
    wy = (0.5 - np.log((1 + sl) / (1 - sl)) / (4 * math.pi)) * npx
    fx, fy = np.clip((wx - ox - .5).astype(int), 0, dem.shape[1] - 1), np.clip((wy - oy - .5).astype(int), 0, dem.shape[0] - 1)
    nele = (dem[fy, fx] * .25).round().astype(np.int64)

    # ---- names
    label = {}
    lab_list = []
    way_lab = np.zeros(nw, np.int64)
    for i in range(nw):
        k = (W.rf[i], W.name[i])
        if k not in label:
            label[k] = len(lab_list); lab_list.append(k)
        way_lab[i] = label[k]
    elab = way_lab[ew]

    # ---- turn rules -> segment pairs
    log("resolving turn rules")
    wayix = {int(w): i for i, w in enumerate(W.id)}
    at_node = defaultdict(list)
    need = {r[1] for r in rules}
    if need:
        nr = uniq[used]
        flagged = np.isin(nr, np.array(list(need), np.int64))
        for e in np.flatnonzero(flagged[na] | flagged[nb]):
            for n in {int(na[e]), int(nb[e])}:
                if flagged[n]:
                    at_node[int(nr[n])].append(int(e))
    rule_by_from = defaultdict(list)
    for a, v, b, only in rules:
        wa, wb = wayix.get(a), wayix.get(b)
        if wa is None or wb is None:
            continue
        fa = [e for e in at_node.get(v, ()) if ew[e] == wa]
        fb = [e for e in at_node.get(v, ()) if ew[e] == wb]
        if len(fa) == 1 and len(fb) >= 1:
            for e in fb[:1] if len(fb) == 1 else []:
                rule_by_from[fa[0]].append((e, only))

    # ---- blocks
    log("writing road blocks")
    bz = np.where(lay2, 11, 10)
    bx = np.zeros(ne, np.int64); by = np.zeros(ne, np.int64)
    for z in (10, 11):
        m = bz == z
        bx[m], by[m] = tile_of(nlon[na[m]] / 1e6, nlat[na[m]] / 1e6, z)
    xo = np.argsort(x_seg, kind="stable"); x_seg, x_kind, x_dir, x_at = x_seg[xo], x_kind[xo], x_dir[xo], x_at[xo]
    order = np.lexsort((morton(nlon[na] + 180_000_000, nlat[na] + 90_000_000), by, bx, bz))
    order = order[keep[order]]
    key = np.stack([bz[order], bx[order], by[order]], 1)
    cut = np.flatnonzero(np.any(np.diff(key, axis=0) != 0, axis=1)) + 1
    groups = np.split(order, cut)
    loc = np.full(ne, -1, np.int64)
    for g in groups:
        loc[g] = np.arange(len(g))
    man = {"g1": {}, "g2": {}}
    simp = simplify_points(W, es, et)
    total = 0
    for g in groups:
        z, x, y = int(bz[g[0]]), int(bx[g[0]]), int(by[g[0]])
        nodes = np.unique(np.concatenate([na[g], nb[g]]))
        nodes = nodes[np.argsort(morton(nlon[nodes] + 180_000_000, nlat[nodes] + 90_000_000))]
        nl = np.zeros(0)
        look = dict(zip(nodes.tolist(), range(len(nodes))))
        fa = np.array([look[i] for i in na[g].tolist()]); fb = np.array([look[i] for i in nb[g].tolist()])
        labs, li = np.unique(elab[g], return_inverse=True)
        rl = []
        for i, e in enumerate(g.tolist()):
            for b, only in rule_by_from.get(e, ()):
                if loc[b] >= 0:
                    rl.append([i, int(bz[b]), int(bx[b]), int(by[b]), int(loc[b]), only])
        cnts, geo = simp(g)
        q0, q1 = np.searchsorted(x_seg, g), np.searchsorted(x_seg, g, side="right")
        xi = np.repeat(q0 - np.concatenate([[0], np.cumsum(q1 - q0)[:-1]]), q1 - q0) + np.arange((q1 - q0).sum())
        xl = np.repeat(np.arange(len(g)), q1 - q0)
        hn = h_off[g + 1] - h_off[g]
        hi = np.repeat(h_off[g] - np.concatenate([[0], np.cumsum(hn)[:-1]]), hn) + np.arange(hn.sum())
        hz = h_z[hi] - np.where(np.concatenate([[True], np.diff(np.repeat(np.arange(len(g)), hn)) != 0])[:len(hi)], np.repeat(nele[na[g]], hn), np.concatenate([[0], h_z[hi][:-1]])[:len(hi)])
        head = json.dumps({"n": len(nodes), "m": len(g), "p": int(cnts.sum()), "x": len(xi), "h": int(hn.sum()),
                           "names": [list(lab_list[k]) for k in labs.tolist()], "rules": rl},
                          ensure_ascii=False, separators=(",", ":")).encode()
        parts = [dz(nlon[nodes]), dz(nlat[nodes]), dz(nele[nodes]), nflag[nodes].tobytes(),
                 dz(fa), zz(fb - fa), u8(cls[g]), uv(flg[g]), u8(np.round(mph[g])), uv(li),
                 uv(np.maximum(1, np.round(L[g]))), uv(np.maximum(1, np.round(T[g] * 10))),
                 u8(np.round(C[g] * 50)), u8(np.round(H[g] * 50)), u8(np.round(Q[g] * 50)), u8(np.round(S[g] * 50)),
                 u8(np.round(sig_km[g] * 10)), uv(np.round(up[g])), uv(np.round(dn[g])),
                 uv(cnts), zz(geo[:, 0]), zz(geo[:, 1]),
                 uv(np.diff(xl, prepend=0)), u8(x_kind[xi] | x_dir[xi] << 4), uv(x_at[xi]), zz(hz)]
        raw = b"LW01" + len(head).to_bytes(4, "little") + head + b"".join(parts)
        d = "g1" if z == 10 else "g2"
        sz = write_gz(f"{out}/{d}/{x}/{y}.bin", raw)
        man[d][f"{x}/{y}"] = sz
        total += sz
    log(f"  {len(man['g1'])} trip blocks ({sum(man['g1'].values()) / 1e6:.1f} MB), "
        f"{len(man['g2'])} local blocks ({sum(man['g2'].values()) / 1e6:.1f} MB)")

    log("shading hills")
    shade, ssize = enrich.shade(out, dem, known, ox, oy, DZ, A.workers, log) if A.terrain != "none" else ({}, 0)
    log(f"  {sum(len(v) for z in shade.values() for v in z.values()):,} tiles ({ssize / 1e6:.1f} MB)")

    # ---- map tiles
    log("drawing map tiles")
    del inv, uniq, brk, land, order, key, groups, bx, by, bz, at_node, look, wayix, nid, npos, sig, stp, cs, cp, seg, simp
    W.ref = None
    gc.collect()
    lev = np.round(np.clip(F, 0, 1) * 20).astype(int) * 5
    tiles, tsize = mvt.build(out, W, es, et, ew, eoff, cls, flg, lev, keep, areas, places, area_names, pois, bbox, A.workers, log)
    log(f"  {sum(len(v) for v in tiles.values()):,} tiles ({tsize / 1e6:.1f} MB)")

    # ---- place list for searching with no signal
    order_k = {"city": 0, "town": 1, "park": 2, "village": 3, "lake": 4, "hamlet": 5, "suburb": 6, "neighbourhood": 7, "locality": 8}
    seen, pl = set(), []
    for p in sorted(places + area_names + [(n, k, round(x, 5), round(y, 5), 0) for k, n, x, y, *_ in pois if k != "fuel" and n != "Viewpoint"],
                    key=lambda p: (order_k.get(p[1], 9), -p[4])):
        k = (p[0], round(p[2], 1), round(p[3], 1))
        if k not in seen:
            seen.add(k); pl.append(p[:4])
    with open(f"{out}/places.json", "w") as f:
        json.dump(pl, f, ensure_ascii=False, separators=(",", ":"))

    ok = keep & ~lay2 & (L > 0)
    manifest = {
        "region": A.region, "build": time.strftime("%Y%m%d%H%M"),
        "bounds": [round(float(v), 4) for v in bbox],
        "counts": bool((flg & F_COUNT).any()), "terrain": bool(dem.any()),
        "roadKm": int(L[keep].sum() / 1000), "funKm": int(L[ok & (F > .5)].sum() / 1000),
        "g1": man["g1"], "g2": man["g2"], "map": tiles, "shade": shade,
        "bytes": {"graph": total, "map": tsize, "shade": ssize},
    }
    with open(f"{out}/manifest.json", "w") as f:
        json.dump(manifest, f, separators=(",", ":"))
    log(f"{manifest['roadKm']:,} km of road, {manifest['funKm']:,} km of it scoring over 50")
    # known roads, good and dull, as a check that the scoring makes sense
    ref_of = np.array([lab_list[k][0] for k in range(len(lab_list))], dtype=object)
    name_of = np.array([lab_list[k][1] for k in range(len(lab_list))], dtype=object)
    x0, y0 = W.x[es], W.y[es]
    log("known roads: score, miles, then curves / hills / quiet / scenery / limit")
    for want in ("RM 335", "RM 336", "RM 337", "RM 470", "RM 2769", "RM 1431", "FM 170", "FM 1486", "FM 149", "FM 1097", "FM 1774", "FM 1375", "FM 2854",
                 "FM 1488", "FM 1960", "FM 390", "FM 50", "TX 105", "TX 118", "TX 16", "I 45", "I 10", "=Cow Creek Road", "=Lime Creek Road", "=River Road", "=Park Road 1C"):
        ids = np.flatnonzero(name_of == want[1:]) if want[0] == "=" else np.flatnonzero(ref_of == want)
        m = np.isin(elab, ids) & keep & ((cls < 6) | (want[0] == "="))
        if m.any():
            wt = L[m] / L[m].sum()
            log(f"   {want.strip('='):16s} {100 * (F[m] * wt).sum():3.0f}  {L[m].sum() / 1609:6.1f} mi   " + " / ".join(f"{100 * (v[m] * wt).sum():.0f}" for v in (C, H, Q, S)) + f" / {(mph[m] * wt).sum():.0f}")
    for city, cy, cx in (("Houston", 30.0, -95.45), ("Austin", 30.3, -97.8), ("San Antonio", 29.5, -98.5), ("Dallas", 32.8, -96.8), ("Alpine", 30.3, -103.6)):
        near = ok & (np.hypot((x0 - cx) * .866, y0 - cy) < .87) & (F > .3)
        d = defaultdict(lambda: [0.0, 0.0])
        for e in np.flatnonzero(near).tolist():
            b = d[elab[e]]; b[0] += float(L[e]); b[1] += float(L[e] * F[e])
        t = sorted(((v[1] / v[0], v[0], lab_list[k]) for k, v in d.items() if v[0] > 4000 and any(lab_list[k])), reverse=True)[:14]
        log(f"best within 60 miles of {city}: " + "; ".join(f"{k[0] or k[1]} {s * 100:.0f} ({l / 1609:.0f} mi)" for s, l, k in t))
    # the best stretches statewide
    best = defaultdict(lambda: [0.0, 0.0])
    for e in np.flatnonzero(ok & (F > .35)).tolist():
        b = best[lab_list[elab[e]]]
        b[0] += float(L[e]); b[1] += float(L[e] * F[e])
    top = sorted(((v[1] / v[0], v[0], k) for k, v in best.items() if v[0] > 5000 and (k[0] or k[1])), reverse=True)[:25]
    log("highest scoring roads:")
    for s, l, k in top:
        log(f"   {s * 100:3.0f}  {l / 1609:5.1f} mi  {k[0]} {k[1]}")
    log("done")


def controls(W, es, et, eoff, L, c_id, c_kind, c_dir, deg, nid, inv, nflag):
    """
    Puts each sign, signal and crossing on the stretch of road it governs, and says which way of travel it is for.
    Mappers usually say. When they don't, a sign belongs to the junction it stands closest to.
    Signs drawn right on a junction go into the junction's own flags (stop 2, all-way 4, rail 8, cattle 16, yield 32).
    """
    bit = np.zeros(8, np.uint8); bit[[K_STOP, K_ALLWAY, K_RAIL, K_CATTLE, K_YIELD]] = [2, 6, 8, 16, 32]
    O = [[], [], [], []]
    if not len(c_id):
        return tuple(np.zeros(0, np.int64) for _ in O)
    at = np.searchsorted(c_id, W.ref); at[at == len(c_id)] = 0
    P = np.flatnonzero(c_id[at] == W.ref)
    way = np.searchsorted(W.off, P, side="right") - 1
    kx = 111320 * np.cos(np.radians(W.y[P]))
    for p, w, c in zip(P.tolist(), way.tolist(), at[P].tolist()):
        k, d = int(c_kind[c]), int(c_dir[c])
        a, b = int(eoff[w]), int(eoff[w + 1])
        g = a + int(np.searchsorted(et[a:b], p))                      # segment whose end is at or after this point
        if g >= b:
            continue
        one = bool(W.flg[w] & F_ONEWAY)
        tie = p == et[g] or p == es[g]
        if tie and deg[nid[inv[p]]] >= 3 and not d:
            nflag[nid[inv[p]]] |= bit[k]                              # signals are flagged already
            continue
        if k in (K_RAIL, K_CATTLE):
            d = 1 if one else 3
        if tie:                                                       # where two pieces of road meet: the piece you arrive on
            for q in (g, g + 1):
                if q >= b:
                    continue
                if p == et[q] and (not d or d & 1):
                    O[0].append(q); O[1].append(k); O[2].append(1); O[3].append(L[q])
                elif p == es[q] and not one and (not d or d & 2):
                    O[0].append(q); O[1].append(k); O[2].append(2); O[3].append(0)
            continue
        i = np.arange(es[g], et[g])
        c0 = np.cumsum(np.hypot((W.x[i + 1] - W.x[i]) * 111320 * math.cos(math.radians(W.y[p])), (W.y[i + 1] - W.y[i]) * 110574))
        s = float(c0[p - es[g] - 1])
        if one:
            d = 1
        elif not d:
            far = min(s, L[g] - s) > 90
            d = 3 if far and k == K_SIGNAL else 1 if L[g] - s <= s else 2
        O[0].append(g); O[1].append(k); O[2].append(d); O[3].append(s)
    return tuple(np.round(np.array(o, np.float64)).astype(np.int64) for o in O)


HSTEP = 250


@njit(cache=True)
def _heights(off, X, Y, bridge, es, et, ew, k, hoff, dem, ox, oy, demz):
    out = np.zeros(hoff[-1], np.int64)
    npx = 256.0 * 2.0 ** demz

    def z(x, y):
        s = math.sin(math.radians(y))
        return bilinear(dem, ox, oy, (x + 180.0) / 360.0 * npx, (0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * npx)

    for g in range(len(es)):
        if not k[g]:
            continue
        a, b = es[g], et[g]
        kx, ky = 111320.0 * math.cos(math.radians(Y[a])), 110574.0
        d = np.zeros(b - a + 1)
        for i in range(a + 1, b + 1):
            d[i - a] = d[i - a - 1] + math.hypot((X[i] - X[i - 1]) * kx, (Y[i] - Y[i - 1]) * ky)
        D = d[-1]
        for j in range(k[g]):
            v = 0.0
            for o in (-45.0, 0.0, 45.0):
                s = min(D, max(0.0, D * (j + 1) / (k[g] + 1) + o))
                i = min(b - a, max(1, np.searchsorted(d, s)))
                q = d[i] - d[i - 1]
                r = (s - d[i - 1]) / q if q > 0 else 0.0
                v += z(X[a + i - 1] + (X[a + i] - X[a + i - 1]) * r, Y[a + i - 1] + (Y[a + i] - Y[a + i - 1]) * r) / 3
            if bridge[ew[g]]:
                v = z(X[a], Y[a]) + (z(X[b], Y[b]) - z(X[a], Y[a])) * (j + 1) / (k[g] + 1)
            out[hoff[g] + j] = int(round(v))
    return out


def heights(off, X, Y, bridge, es, et, ew, L, dem, ox, oy, demz):
    """a height every 250 m along each segment; how many follows from its length, so the app can work it out too"""
    k = np.minimum(255, np.maximum(1, np.round(L)).astype(np.int64) // HSTEP)
    hoff = np.concatenate([[0], np.cumsum(k)])
    return hoff, _heights(off, X, Y, bridge, es, et, ew, k, hoff, dem, ox, oy, demz)


def simplify_points(W, es, et):
    """middle points of a segment, thinned to about 1.5 m and stored as 1e-5 degree steps"""
    @njit
    def run(X, Y, g, es, et, tol):
        n = 0
        for e in g: n += et[e] - es[e]
        gx = np.zeros(n, np.int64); gy = np.zeros(n, np.int64); cnt = np.zeros(len(g), np.int64)
        k = 0
        stack = np.zeros((4096, 2), np.int64)
        for q in range(len(g)):
            a, b = es[g[q]], et[g[q]]
            m = b - a + 1
            use = np.zeros(m, np.bool_)
            kx = math.cos(math.radians(Y[a])) * 111320.0
            sp = 1; stack[0, 0], stack[0, 1] = a, b
            while sp:
                sp -= 1
                i, j = stack[sp, 0], stack[sp, 1]
                if j - i < 2: continue
                x0, y0 = X[i] * kx, Y[i] * 110574.0
                dx, dy = X[j] * kx - x0, Y[j] * 110574.0 - y0
                l2 = dx * dx + dy * dy
                best, bi = tol * tol, -1
                for p in range(i + 1, j):
                    ux, uy = X[p] * kx - x0, Y[p] * 110574.0 - y0
                    t = min(1.0, max(0.0, (ux * dx + uy * dy) / l2)) if l2 > 0 else 0.0
                    ex, ey = ux - t * dx, uy - t * dy
                    dd = ex * ex + ey * ey
                    if dd > best: best, bi = dd, p
                if bi >= 0 and sp + 2 < 4096:
                    use[bi - a] = True
                    stack[sp, 0], stack[sp, 1] = i, bi
                    stack[sp + 1, 0], stack[sp + 1, 1] = bi, j
                    sp += 2
            px, py = int(round(X[a] * 1e5)), int(round(Y[a] * 1e5))
            c = 0
            for p in range(a + 1, b):
                if use[p - a]:
                    x, y = int(round(X[p] * 1e5)), int(round(Y[p] * 1e5))
                    gx[k], gy[k] = x - px, y - py
                    px, py = x, y
                    k += 1; c += 1
            cnt[q] = c
        return cnt, gx[:k], gy[:k]

    def f(g):
        cnt, gx, gy = run(W.x, W.y, g, es, et, 1.5)
        return cnt, np.stack([gx, gy], 1)
    return f


if __name__ == "__main__":
    main()
