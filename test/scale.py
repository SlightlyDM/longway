# stress sample: many copies of a real town laid out over central Texas and joined by highways
import osmium, sys, math
from osmium.osm.mutable import Node, Way, Relation
src, out, NX, NY = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
nodes, ways, rels = {}, [], []
class H(osmium.SimpleHandler):
    def node(s, n): nodes[n.id] = (n.location.lon, n.location.lat, dict(n.tags))
    def way(s, w):
        if w.tags: ways.append((w.id, [n.ref for n in w.nodes], dict(w.tags)))
    def relation(s, r):
        if r.tags.get('type') == 'restriction': rels.append((r.id, [(m.type, m.ref, m.role) for m in r.members], dict(r.tags)))
H().apply_file(src)
hw = {i for _, ns, t in ways if t.get('highway') in ('primary','secondary','tertiary','unclassified') for i in ns if i in nodes}
xs = sorted(nodes[i][0] for i in hw); ys = sorted(nodes[i][1] for i in hw)
x0, x1, y0, y1 = xs[len(xs)//50], xs[-len(xs)//50], ys[len(ys)//50], ys[-len(ys)//50]
W, Hh = x1 - x0, y1 - y0
print('town', W, Hh, len(nodes), len(ways))
def near(x, y): return min(hw, key=lambda i: (nodes[i][0]-x)**2 + (nodes[i][1]-y)**2)
fr = (.15, .5, .85)
E = [near(x1, y0+Hh*f) for f in fr]; We = [near(x0, y0+Hh*f) for f in fr]
N = [near(x0+W*f, y1) for f in fr]; S = [near(x0+W*f, y0) for f in fr]
GX, GY = W*1.25, Hh*1.25
OX, OY = -98.5, 29.6
K = 10_000_000_000
import os
if os.path.exists(out): os.remove(out)
w = osmium.SimpleWriter(out)
nid = lambda c, i: i + (c + 1) * K
cells = [(a, b, b*NX+a) for b in range(NY) for a in range(NX)]
for a, b, c in cells:
    for i, (x, y, t) in nodes.items(): w.add_node(Node(id=nid(c, i), location=(x-x0+OX+a*GX, y-y0+OY+b*GY), tags=t))
extra = 9 * 10**15
links = []
for a, b, c in cells:
    for k in range(3):
        for da, db, p, q in ((1, 0, E, We), (0, 1, N, S)):
            if a+da < NX and b+db < NY:
                c2 = (b+db)*NX+a+da
                n1, n2 = nodes[p[k]], nodes[q[k]]
                ax, ay = n1[0]-x0+OX+a*GX, n1[1]-y0+OY+b*GY; bx, by = n2[0]-x0+OX+(a+da)*GX, n2[1]-y0+OY+(b+db)*GY
                mids = []
                for j in range(1, 24):
                    r = j/24; amp = 0.0015*((a*7+b*3+k) % 4)/3
                    dx, dy = bx-ax, by-ay; L = math.hypot(dx, dy)
                    o = amp*math.sin(r*math.pi*8)
                    extra += 1; mids.append(extra)
                    w.add_node(Node(id=extra, location=(ax+dx*r-dy/L*o, ay+dy*r+dx/L*o)))
                links.append(([nid(c, p[k])]+mids+[nid(c2, q[k])], {'highway': ['primary','secondary','tertiary'][k], 'ref': f'FM {1000+c*3+k}', 'maxspeed': '60 mph'}))
for a, b, c in cells:
    for i, ns, t in ways: w.add_way(Way(id=nid(c, i), nodes=[nid(c, n) for n in ns if n in nodes], tags=t))
for i, (ns, t) in enumerate(links): w.add_way(Way(id=8*10**15+i, nodes=ns, tags=t))
for a, b, c in cells:
    for i, ms, t in rels: w.add_relation(Relation(id=nid(c, i), members=[osmium.osm.RelationMember(nid(c, r), ty, ro) if False else (ty, nid(c, r), ro) for ty, r, ro in ms], tags=t))
w.close()
