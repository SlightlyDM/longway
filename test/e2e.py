import sys, time, json, threading, http.server, functools
from playwright.sync_api import sync_playwright
SITE, OUT = sys.argv[1], '/tmp/shots'
import os; os.makedirs(OUT, exist_ok=True)
class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 8123), functools.partial(H, directory=SITE)); threading.Thread(target=srv.serve_forever, daemon=True).start()
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
    c = b.new_context(viewport={'width': 390, 'height': 780}, device_scale_factor=1.5, has_touch=True, is_mobile=True, permissions=['geolocation'], geolocation={'latitude': 42.5063, 'longitude': 1.5218, 'accuracy': 8})
    g = c.new_page(); errs = []
    g.on('console', lambda m: errs.append(m.text) if m.type in ('error', 'warning') else None); g.on('pageerror', lambda e: errs.append('PAGEERR ' + str(e) + ' ' + (e.stack or '')[:300]))
    g.goto('http://127.0.0.1:8123/'); g.wait_for_timeout(3500); g.screenshot(path=OUT + '/1home.png')
    g.click('#open-to'); g.fill('#q', 'sold'); g.wait_for_timeout(600); g.screenshot(path=OUT + '/2search.png')
    g.click('#hits button >> text=Soldeu', timeout=4000); g.wait_for_timeout(300)
    g.click('#plan'); g.wait_for_selector('#start', timeout=20000); g.wait_for_timeout(1800); g.screenshot(path=OUT + '/3route.png')
    print('result:', g.inner_text('#result')[:300].replace('\n', ' | '))
    g.click('#fab-fun'); g.wait_for_timeout(700); g.click('#fab-fun')
    g.click('#open-set'); g.wait_for_timeout(300); g.screenshot(path=OUT + '/4set.png'); g.click('#settings .back'); g.wait_for_timeout(500)
    # drive it with fake GPS along the planned line
    pts = g.evaluate('''()=>{const r=LWapp.route,n=new LW.Nav(r),o=[];for(let s=0;s<r.meters;s+=22)o.push(n.point(s));return o.map(p=>[p.lat,p.lon,p.h])}''')
    g.click('#start'); g.wait_for_timeout(300)
    said = []
    for i, (la, lo, h) in enumerate(pts[:70]):
        c.set_geolocation({'latitude': la, 'longitude': lo, 'accuracy': 6}); g.wait_for_timeout(330)
        s = g.evaluate('LWapp.lastSaid')
        if s and (not said or said[-1] != s): said.append(s)
        if i == 40: g.screenshot(path=OUT + '/5drive.png')
    print('said:', said)
    print('off route?', g.evaluate('LWapp.u && LWapp.u.offRoute'), 'pos', g.evaluate('LWapp.nav && Math.round(LWapp.nav.pos)'))
    # wrong turn: wander off
    la, lo, h = pts[70]; import math
    for i in range(22):
        c.set_geolocation({'latitude': la + .00016 * i, 'longitude': lo - .00012 * i, 'accuracy': 6}); g.wait_for_timeout(330)
        if i == 9: g.screenshot(path=OUT + '/6lost.png')
    print('after wrong turn:', g.inner_text('#sign').replace('\n', ' | '), '| said', g.evaluate('LWapp.lastSaid'))
    g.click('#t-up'); g.wait_for_timeout(500); g.screenshot(path=OUT + '/7rate.png'); print('ratings', g.evaluate('LWapp.ratings.map(r=>[r.name,r.v,r.keys.length])'))
    g.click('#d-direct'); g.wait_for_timeout(1500); print('direct:', g.inner_text('#eta').replace('\n', ' '))
    g.click('#d-end'); g.wait_for_timeout(1200)
    # loop
    g.click('#clear'); g.click('#m-loop'); g.wait_for_timeout(200); g.click('#plan'); g.wait_for_selector('#start', timeout=20000); g.wait_for_timeout(1500); g.screenshot(path=OUT + '/8loop.png'); print('loop:', g.inner_text('#result')[:200].replace('\n', ' | '))
    # offline: save everything, cut the network, reload, plan again
    g.wait_for_function('navigator.serviceWorker.ready.then(()=>true)'); g.click('#open-set'); g.click('#s-dl'); g.wait_for_function("localStorage.getItem('lw.saved')==='true'", timeout=60000); g.wait_for_timeout(300); print('saved:', g.inner_text('#s-off'))
    c.set_offline(True)
    g.reload(); g.wait_for_timeout(3000); print('offline after reload'); g.click('#open-to'); g.fill('#q', 'consell'); g.wait_for_timeout(2500); print('street search:', g.inner_text('#hits')[:160].replace('\n', ' | ')); g.click('#search .back'); g.click('#m-loop'); g.click('#plan'); g.wait_for_selector('#start', timeout=20000); g.wait_for_timeout(1200); g.screenshot(path=OUT + '/9offline.png'); print('offline loop:', g.inner_text('#result')[:120].replace('\n', ' | '))
    print('errors:', [e for e in errs if 'net::ERR' not in e][:12])
    b.close()
