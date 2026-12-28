"""A small made-up road network where the right warning for every approach is known."""
import json, os, shutil, subprocess, sys
import osmium
HERE = os.path.dirname(os.path.abspath(__file__)); D = '/tmp/signs'; shutil.rmtree(D, ignore_errors=True); os.makedirs(D)
K = 1 / 111320; N = {}; W = []; nid = [0]; tags = {}
def node(name, x, y, **t): nid[0] += 1; N[name] = (nid[0], -97 + x * K / .8660254, 30 + y * K); tags[name] = {k.replace('__', ':'): v for k, v in t.items()}; return name
def way(hw, ref, *pts, **t): W.append((hw, ref, pts, t))
# FM 1 runs west to east for 20 km. Things cross it.
node('W', -10000, 0); node('E', 10000, 0)
for i, x in enumerate((-8000, -6000, -4000, -2000, 0, 2000, 4000, 6000, 8000)): node(f'J{i}', x, 0)
for i, x in enumerate((-8000, -6000, -4000, -2000, 0, 2000, 4000, 6000, 8000)): node(f'N{i}', x, 3000); node(f'S{i}', x, -3000)
# a stop sign just south of J0 with its direction given (the way is drawn northward), and one north of it with none given
node('s0', -8000, -15, highway='stop', direction='forward'); node('n0', -8000, 15, highway='stop')
# J1: sign on the junction itself, all ways. J2: nothing mapped. J3: a signal on the junction
tags['J1'] = {'highway': 'stop', 'stop': 'all'}; tags['J3'] = {'highway': 'traffic_signals'}
# J4: signal poles short of the junction on FM 1, facing each way, with directions given
node('w4', -20, 0, highway='traffic_signals', traffic_signals__direction='forward'); node('e4', 20, 0, highway='traffic_signals', traffic_signals__direction='backward')
# J5: a rail crossing and a cattle guard out in the open on the north leg. J6: FM 2, same size as FM 1, ends there. J7: yield. J8: sign mapped on the junction, minor road stops
node('r5', 2000, 1500, railway='level_crossing'); node('c5', 2000, 2200, barrier='cattle_grid'); node('y7', 6000, 18, highway='give_way'); tags['J8'] = {'highway': 'stop'}
way('secondary', 'FM 1', 'W', 'J0', 'J1', 'J2', 'J3', 'w4', 'J4', 'e4', 'J5', 'J6', 'J7', 'J8', 'E')
way('unclassified', 'CR 0', 'S0', 's0', 'J0', 'n0', 'N0'); way('unclassified', 'CR 1', 'S1', 'J1', 'N1'); way('unclassified', 'CR 2', 'S2', 'J2', 'N2'); way('unclassified', 'CR 3', 'S3', 'J3', 'N3'); way('unclassified', 'CR 4', 'S4', 'J4', 'N4')
way('unclassified', 'CR 5', 'S5', 'J5', 'r5', 'c5', 'N5'); way('secondary', 'FM 2', 'J6', 'N6'); way('unclassified', 'CR 7', 'N7', 'y7', 'J7', 'S7'); way('unclassified', 'CR 8', 'S8', 'J8', 'N8')
way('unclassified', 'CR 90', *[f'N{i}' for i in range(9)]); way('unclassified', 'CR 91', *[f'S{i}' for i in range(9)])
f = f'{D}/t.osm.pbf'; w = osmium.SimpleWriter(f)
for n, (i, x, y) in N.items(): w.add_node(osmium.osm.mutable.Node(id=i, location=(x, y), tags=tags[n]))
for i, (hw, ref, pts, t) in enumerate(W): w.add_way(osmium.osm.mutable.Way(id=i + 1, nodes=[N[p][0] for p in pts], tags={'highway': hw, 'ref': ref, 'maxspeed': '55 mph', 'surface': 'asphalt', **t}))
w.close(); r = subprocess.run([sys.executable, HERE + '/../build/build_data.py', '--pbf', f, '--out', D, '--terrain', 'none', '--txdot', 'none'], capture_output=True, text=True)
if r.returncode: print(r.stdout[-800:], r.stderr[-2000:]); sys.exit(1)
P = lambda n: [N[n][2], N[n][1]]
# from, to, what should be met in between (kinds in order, within 80 m of where they are)
T = [('S0', 'N0', ['stop']), ('N0', 'S0', ['stop']), ('W', 'J2', ['allway']), ('S1', 'N1', ['allway']), ('S2', 'N2', ['likely']), ('N2', 'S2', ['likely']), ('S3', 'N3', ['signal']), ('J2', 'J5', ['signal', 'signal']), ('E', 'J5', []), ('S5', 'N5', ['likely', 'rail', 'cattle']),
     ('N5', 'S5', ['cattle', 'rail', 'likely']), ('N6', 'E', ['likely']), ('W', 'J1', []), ('N7', 'S7', ['yield']), ('S8', 'N8', ['stop']), ('J5', 'E', [])]
js = f"""const {{LW,load}}=require('{HERE}/lib.js');const {{g}}=load('{D}'),P=new LW.Planner(g,{{}});let bad=0;for(const [a,b,want,x,y] of {json.dumps([(a, b, k, P(a), P(b)) for a, b, k in T])}){{const A=P.snap(...x),B=P.snap(...y),q=P.plan(A,B,0),R=P.finish(q,A,B),got=R.stops.filter(s=>s.at>30&&s.at<R.meters-30).map(s=>s.kind),ok=JSON.stringify(got)===JSON.stringify(want);if(!ok)bad++;console.log(ok?'ok  ':'FAIL',a,'->',b,(R.meters/1000).toFixed(1)+' km','met',JSON.stringify(R.stops.map(s=>s.kind+'@'+Math.round(s.at)+(s.road?' '+s.road:''))),ok?'':'wanted '+want);}}console.log(bad?bad+' problems':'all good');process.exit(bad?1:0)"""
sys.exit(subprocess.run(['node', '-e', js], cwd=HERE).returncode)
