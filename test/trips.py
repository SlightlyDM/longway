"""Drives a trip with fake GPS, then goes through the driving screen, the recap, ratings and the trips list."""
import functools, http.server, json, os, sys, threading
from playwright.sync_api import sync_playwright
SITE, NAME = sys.argv[1], sys.argv[2]; A, B, DEST = json.loads(sys.argv[3]); W = int(sys.argv[4]) if len(sys.argv) > 4 else 390; OUT = '/tmp/shots'; os.makedirs(OUT, exist_ok=True)
class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
if SITE.startswith('http'): U = SITE
else: srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(H, directory=SITE)); threading.Thread(target=srv.serve_forever, daemon=True).start(); U = f'http://127.0.0.1:{srv.server_port}/'
fails = []
def ok(c, m): print(('ok   ' if c else 'FAIL ') + m); fails.append(m) if not c else None
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
    c = b.new_context(viewport={'width': W, 'height': 800}, device_scale_factor=2, has_touch=True, is_mobile=True, accept_downloads=True, permissions=['geolocation'], geolocation={'latitude': A[0], 'longitude': A[1], 'accuracy': 6}, timezone_id='America/Chicago'); g = c.new_page(); errs = []
    g.on('pageerror', lambda e: errs.append(str(e) + (e.stack or '')[:300])); g.on('console', lambda m: errs.append(m.text[:300]) if m.type == 'error' else None); T = lambda s: g.inner_text(s).replace('\n', ' | ')
    g.add_init_script("if(!localStorage.getItem('lw.set'))localStorage.setItem('lw.set', JSON.stringify({look:'day'}))"); shot = lambda n: g.screenshot(path=f'{OUT}/{NAME}_{n}.png')
    g.goto(U); g.wait_for_timeout(3500); shot('home'); g.click('#fab-trips'); g.wait_for_timeout(400); print('empty list:', T('#trip-list')); g.click('#trips .back')
    g.evaluate("([a,b,n])=>{const S=LWapp;S.from={name:'Start',lat:a[0],lon:a[1]};S.to={name:n,lat:b[0],lon:b[1]};S.extra=6}", [A, B, DEST]); g.click('#plan'); g.wait_for_selector('#start', timeout=30000); g.wait_for_timeout(1500); shot('plan'); print('plan:', T('#result')); print('stops on route:', g.evaluate("LWapp.route.stops.reduce((o,s)=>{o[s.kind]=(o[s.kind]||0)+1;return o},{})"))
    # hand the app a fix every second along the route, a bit off to the side like a real phone, at the speeds the road allows
    g.evaluate("""()=>{const r=LWapp.route,S=LWapp;S.from=null;window.__r=r;let s=0,k=0,t=Date.now();const n=new LW.Nav(r),o=[];while(s<r.meters){const q=r.segs[n.segAt(s)],v=Math.max(5,Math.min(33,(r.cum[q.b]-r.cum[q.a])/Math.max(.1,r.tcum[q.b]-r.tcum[q.a])))*(1+.12*Math.sin(k/9));s+=v;const p=n.point(s);o.push({lat:p.lat+Math.sin(k/5)*3e-5,lon:p.lon+Math.cos(k/7)*3e-5,heading:p.h,speed:v,acc:6,at:s});k++}window.__f=o;window.__said=[];const u=window.SpeechSynthesisUtterance;speechSynthesis.speak=x=>window.__said.push(x.text)}""")
    n = g.evaluate('__f.length'); g.click('#start'); g.wait_for_timeout(600); g.evaluate("""()=>{window.__t0=Date.now();window.__go=(a,b)=>{let m=null;for(let i=a;i<b&&i<__f.length;i++){LWapp.fix({...__f[i],t:__t0+i*1000});const u=LWapp.u;if(u&&u.stop&&u.stop.to>60)m={i,...u.stop};window.__saw=window.__saw||{};if(u&&u.stop)__saw[u.stop.kind]=(__saw[u.stop.kind]||0)+1}return m}}""")
    # pictures of the driving screen at a few warnings
    kinds = set(); i = 0
    while i < n - 40 and len(kinds) < 4:
        m = g.evaluate('i=>{for(let k=i;k<__f.length;k++){__go(k,k+1);const u=LWapp.u;if(u.stop&&u.stop.to>60&&u.stop.to<170)return [k,u.stop.kind]}return null}', i)
        if not m: break
        i = m[0] + 1
        if m[1] not in kinds: kinds.add(m[1]); g.wait_for_timeout(1500); shot('drive_' + m[1]); print('warning', m[1], '| ahead:', T('#ahead'), '| gauge:', T('#gauge'), '| eta:', T('#eta'))
    if i < n * .5: g.evaluate('([a,b])=>__go(a,b)', [i, int(n * .6)]); g.wait_for_timeout(1800); shot('drive_mid'); print('mid drive | gauge:', T('#gauge'), '| eta:', T('#eta'))
    print('voice:', g.evaluate("__said.filter(t=>/sign|stop|guard|crossing|yield/i.test(t)).slice(0,6)"), 'warnings seen', g.evaluate('__saw'))
    saved = g.evaluate("LWapp.T.rec.x.length"); print('recorded so far', saved)
    done = g.evaluate("LWapp.nav.pos/LWapp.trip.meters"); g.evaluate(f"__go({max(i, int(n * .6))}, 99999)"); g.wait_for_timeout(400); ok('Arrived' in T('#sign'), 'arrives'); g.wait_for_selector('#recap', timeout=20000); 
    try: g.wait_for_function("LWapp.T.recap&&LWapp.T.recap.sel", timeout=20000)
    except Exception: print('NO RECAP', errs, T('#toast') if g.is_visible('#toast') else '', T('#rc-road')); shot('stuck'); sys.exit(1)
    g.wait_for_timeout(1800); shot('recap')
    r = g.evaluate("(()=>{const R=LWapp.T.recap;return {L:R.L,drive:R.drive,secs:R.secs.map(s=>s.name+' '+(s.b-s.a|0)),route:__r.meters,sec:__f.length,top:R.top,up:R.up,climb:__r.climb,named:R.parts.filter(p=>p.keys.length).reduce((a,p)=>a+p.b-p.a,0)/R.L}})()")
    box = g.evaluate("(()=>{const R=LWapp.T.recap,n=R.D.length,p=[0,n>>2,n>>1,3*n>>2,n-1].map(i=>document.querySelector('#map canvas')&&LWmap.project([R.xy[2*i],R.xy[2*i+1]]));const h=document.getElementById('recap').getBoundingClientRect().top;return p.every(q=>q.x>0&&q.x<innerWidth&&q.y>60&&q.y<h)})()"); ok(box, 'the whole trip is in view above the panel')
    print('stats:', T('#rc-stats')); print('picked:', T('#rc-road')); print('sections:', r['secs'][:14]); ok(abs(r['L'] / r['route'] - 1) < .03, f"distance {r['L']:.0f} vs {r['route']:.0f} m"); ok(abs(r['drive'] / r['sec'] - 1) < .06, f"time {r['drive']:.0f} vs {r['sec']} s"); ok(r['named'] > .97, f"{r['named']*100:.0f}% laid onto mapped roads"); print('     climb', round(r['up']), 'planned', round(r['climb']))
    # rate, change of mind, undo, partial
    keys = "LWapp.ratings.map(r=>[r.name,r.v,r.keys.length,r.m])"
    g.click('#rc-rate [data-v="1"]'); g.wait_for_timeout(300); a = g.evaluate(keys); print('thumb up:', a, '| toast:', T('#toast')); ok(len(a) == 1 and a[0][1] == 1, 'one rating for the picked road'); shot('rated')
    g.click('#toast button'); g.wait_for_timeout(200); ok(g.evaluate(keys) == [], 'undo clears it'); g.click('#rc-rate [data-v="1"]'); g.wait_for_timeout(200)
    bx = g.evaluate("(()=>{const r=document.getElementById('rc-plot').getBoundingClientRect(),a=document.getElementById('rc-a').getBoundingClientRect(),b=document.getElementById('rc-b').getBoundingClientRect();return [r.x,r.y+44,r.width,a.x+13,b.x+13]})()"); full = g.evaluate("LWapp.T.recap.sel"); mid = (bx[3] + bx[4]) / 2
    g.mouse.move(bx[4], bx[1]); g.mouse.down(); g.mouse.move(mid + 4, bx[1], steps=8); g.mouse.up(); half = g.evaluate("LWapp.T.recap.sel"); ok(half['i'] == full['i'] and half['j'] < full['j'], f'pulling the right end shortens it {full} -> {half}'); print('now:', T('#rc-road'))
    g.click('#rc-rate [data-v="-1"]'); g.wait_for_timeout(300); a = g.evaluate(keys); print('half thumbed down:', a); shot('partial')
    g.click('#rc-rate [data-v="-1"]'); g.wait_for_timeout(200); print('tapped again:', g.evaluate(keys))
    g.mouse.move(bx[0] + bx[2] * .2, bx[1]); g.mouse.down(); g.mouse.move(bx[0] + bx[2] * .45, bx[1], steps=8); g.mouse.up(); print('dragged across:', T('#rc-road')); g.mouse.click(bx[0] + bx[2] * .7, bx[1]); print('tapped chart:', T('#rc-road')); g.click('#rc-next'); g.wait_for_timeout(1300); print('next road:', T('#rc-road')); shot('next'); g.click('#rc-prev')
    g.click('[data-t=spd]'); g.wait_for_timeout(200); shot('speed')
    pt = g.evaluate("(()=>{const R=LWapp.T.recap,i=R.D.length>>2;return [R.xy[2*i],R.xy[2*i+1]]})()")
    ok(g.evaluate('document.documentElement.scrollWidth') <= W, 'nothing wider than the screen'); print('sheet height', g.evaluate("document.getElementById('recap').offsetHeight"), 'scrolls inside', g.evaluate("document.getElementById('recap').scrollHeight>document.getElementById('recap').clientHeight+1"))
    g.click('#rc-back'); g.wait_for_timeout(700); ok(g.is_visible('#start'), 'back to the planned route'); shot('after'); g.click('#tocar'); g.wait_for_timeout(200)
    with g.expect_download() as dl: g.click('#car-go')
    dl.value.save_as('/tmp/sent.gpx')
    g.click('#clear'); g.wait_for_timeout(300); g.click('#fab-trips'); g.wait_for_timeout(500); print('list:', T('#trip-list')); shot('list'); ok(g.locator('.trip').count() == 2, 'the drive and the sent route are both listed')
    g.click('.trip >> nth=0'); g.wait_for_function("LWapp.T.recap&&LWapp.T.recap.sel", timeout=20000); g.wait_for_timeout(1500); print('sent route:', T('#rc-stats'), '|', T('#rc-road')); shot('sent'); g.click('#rc-back'); g.wait_for_timeout(500); ok(g.is_visible('#trip-list'), 'back to the list')
    g.set_input_files('#trip-list input', {'name': 'ride.gpx', 'mimeType': 'application/gpx+xml', 'buffer': ('<?xml version="1.0"?><gpx xmlns="http://www.topografix.com/GPX/1/1"><trk><name>From another app</name><trkseg>' + ''.join(f'<trkpt lat="{q["lat"]:.6f}" lon="{q["lon"]:.6f}"><time>2026-12-27T{15 + k // 3600:02d}:{k // 60 % 60:02d}:{k % 60:02d}Z</time></trkpt>' for k, q in enumerate(g.evaluate('__f'))) + '</trkseg></trk></gpx>').encode()})
    g.wait_for_function("LWapp.T.recap&&LWapp.T.recap.sel&&LWapp.T.recap.m.kind==='file'", timeout=20000); print('imported:', T('#rc-name'), T('#rc-stats')); g.click('#rc-back'); g.wait_for_timeout(500)
    g.set_input_files('#trip-list input', '/tmp/sent.gpx'); g.wait_for_function("LWapp.T.recap&&LWapp.T.recap.sel&&!LWapp.T.recap.timed", timeout=20000); q = g.evaluate("(()=>{const R=LWapp.T.recap;return [R.L/__r.meters,R.parts.filter(p=>p.keys.length).reduce((a,p)=>a+p.b-p.a,0)/R.L,R.good/__r.funMeters]})()"); ok(abs(q[0] - 1) < .02 and q[1] > .97 and abs(q[2] - 1) < .1, f'a route file sent to the car opens as a recap {[round(v, 3) for v in q]}'); print('route file:', T('#rc-name'), T('#rc-stats')); shot('file'); g.click('#rc-back'); g.wait_for_timeout(500)
    k = g.locator('.trip').count(); g.click('#trip-list .x >> nth=0'); g.wait_for_timeout(500); ok(g.locator('.trip').count() == k - 1, 'delete'); g.click('#toast button'); g.wait_for_timeout(500); ok(g.locator('.trip').count() == k, 'undo delete'); g.click('#trips .back')
    # app dies mid-drive, then picks the trip back up
    g.evaluate("([a,b,n])=>{const S=LWapp;S.from={name:'Start',lat:a[0],lon:a[1]};S.to={name:n,lat:b[0],lon:b[1]}}", [A, B, DEST]); g.click('#plan'); g.wait_for_selector('#start', timeout=30000); g.click('#start'); g.wait_for_timeout(400); f0 = g.evaluate('__f'); g.evaluate("(()=>{window.__t0=Date.now()-300000;__go(0,Math.floor(__f.length*.4));document.dispatchEvent(new Event('visibilitychange'))})()"); g.evaluate("Object.defineProperty(document,'hidden',{get:()=>true});document.dispatchEvent(new Event('visibilitychange'))"); g.wait_for_timeout(600)
    g.reload(); g.wait_for_timeout(3000); ok(g.is_visible('#r-yes'), 'offers to resume'); g.click('#r-yes'); g.wait_for_timeout(1500); ok(g.evaluate("LWapp.T.rec&&LWapp.T.rec.x.length") > 20, f"recording carries on with {g.evaluate('LWapp.T.rec.x.length')} points"); g.click('#d-end'); g.wait_for_timeout(2500); print('after ending early:', T('#rc-stats') if g.is_visible('#recap') else 'no recap', '|', T('#toast') if g.is_visible('#toast') else ''); 
    if g.is_visible('#recap'): g.click('#rc-back')
    g.wait_for_timeout(400); g.click('#clear'); g.click('#open-set'); g.wait_for_timeout(300); shot('settings'); g.click('[data-k=hills]'); g.click('#settings .back'); g.wait_for_timeout(500); ok(g.evaluate("LW.hills") is False, 'hills can be turned off')
    print('errors', errs); fails.extend(errs); b.close()
print('PROBLEMS: ' + '; '.join(map(str, fails)) if fails else 'all good'); sys.exit(bool(fails))
