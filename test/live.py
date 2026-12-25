"""Plans and drives real trips on the live site. Small pictures go into the log as text so they can be looked at later."""
import base64, io, sys, time
from PIL import Image
from playwright.sync_api import sync_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else 'https://slightlydm.github.io/longway/'
SHOW = len(sys.argv) < 2
def pic(g, name):
    b = g.screenshot()
    if not SHOW: open(f'/tmp/shots/{name}.png', 'wb').write(b); return
    im = Image.open(io.BytesIO(b)).convert('RGB'); o = io.BytesIO(); im.save(o, 'JPEG', quality=60); t = base64.b64encode(o.getvalue()).decode()
    for i in range(0, len(t), 4000): print(f'PIC {name} {i // 4000:03d} {t[i:i + 4000]}')
trips = [  # name, start, finish, extra-time step
    ('Conroe to Brenham', (30.3119, -95.4561), ('Brenham', 30.1669, -96.3977), (0, 5, 7)),
    ('Conroe to Fredericksburg', (30.3119, -95.4561), ('Fredericksburg', 30.2752, -98.8720), (0, 7)),
    ('Kerrville to Leakey', (30.0474, -99.1403), ('Leakey', 29.7288, -99.7614), (0, 5, 7)),
    ('Austin to Llano', (30.2672, -97.7431), ('Llano', 30.7593, -98.6750), (0, 7)),
]
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
    c = b.new_context(viewport={'width': 390, 'height': 800}, has_touch=True, is_mobile=True, permissions=['geolocation'], geolocation={'latitude': 30.3119, 'longitude': -95.4561, 'accuracy': 8}, timezone_id='America/Chicago')
    g = c.new_page(); errs = []
    g.on('pageerror', lambda e: errs.append(str(e)[:300])); g.on('console', lambda m: errs.append(m.text[:300]) if m.type == 'error' else None)
    g.add_init_script("if(!localStorage.getItem('lw.set'))localStorage.setItem('lw.set', JSON.stringify({look:'day'}))")
    t = time.time(); g.goto(URL); g.wait_for_selector('.maplibregl-ctrl-attrib', timeout=60000); g.wait_for_timeout(5000); print(f'opened in {time.time() - t:.0f} s'); pic(g, 'home')
    g.click('#fab-fun'); g.wait_for_timeout(5000); pic(g, 'fun'); g.click('#fab-fun')
    g.click('#open-to')
    for q in ('Montgomery', 'FM 1486', 'Research Forest Dr', '800 W Dallas St, Conroe'):
        g.fill('#q', q); g.wait_for_timeout(9000); print(f'search "{q}":', g.inner_text('#hits')[:420].replace('\n', ' | '))
    g.click('#search .back')
    for name, a, (dn, dla, dlo), steps in trips:
        for s in steps:
            g.evaluate("([a,b,n,s])=>{const S=LWapp;S.mode='go';S.from={name:'Start',lat:a[0],lon:a[1]};S.to={name:n,lat:b[0],lon:b[1]};S.extra=s;S.route=null}", [list(a), [dla, dlo], dn, s])
            if g.is_visible('#clear') : g.evaluate("document.body.classList.remove('planned')")
            t = time.time(); g.evaluate("(()=>{const r=document.getElementById('go-row');r.querySelector('#start')&&(r.querySelector('#start').remove());const b=document.getElementById('plan');b.hidden=false;b.click()})()")
            try: g.wait_for_selector('#start', timeout=90000)
            except Exception: print(name, 'extra step', s, 'NO ROUTE', g.inner_text('#toast')[:200] if g.is_visible('#toast') else ''); continue
            print(f'{name}, slider {s} ({time.time() - t:.1f} s):', g.inner_text('#result')[:520].replace('\n', ' | '), '|| roads:', g.evaluate("LWapp.route.best.map(b=>b.name+' '+(b.m/1609).toFixed(0)+'mi '+Math.round(b.f*100)).join(', ')"), '|| doubles back:', g.evaluate("(()=>{const r=LWapp.route,s=new Set();let d=0;for(const q of r.segs){if(s.has(q.e))d+=r.cum[q.b]-r.cum[q.a];s.add(q.e)}return (d/1609).toFixed(1)+' mi'})()"))
            g.wait_for_timeout(3500)
        pic(g, name.split()[-1])
    # follow the last trip for a while the way a phone would report it
    pts = g.evaluate("(()=>{const r=LWapp.route,n=new LW.Nav(r),o=[];for(let s=0;s<Math.min(r.meters,5000);s+=16)o.push(n.point(s));return o.map(p=>[p.lat,p.lon])})()")
    c.set_geolocation({'latitude': pts[0][0], 'longitude': pts[0][1], 'accuracy': 6}); g.click('#start'); said = []
    for i, (la, lo) in enumerate(pts[:110]):
        c.set_geolocation({'latitude': la, 'longitude': lo, 'accuracy': 6}); g.wait_for_timeout(1000 if i % 1 == 0 else 0); s = g.evaluate('LWapp.lastSaid')
        if s and (not said or said[-1] != s): said.append(s)
    print('spoken:', said); print('off route:', g.evaluate('LWapp.u.offRoute'), 'sign:', g.inner_text('#sign').replace('\n', ' | '), 'dash:', g.inner_text('#dash').replace('\n', ' | ')); pic(g, 'drive'); g.click('#d-end'); g.wait_for_timeout(1500); g.click('#clear')
    for hrs, st in (('loop', 6), ):
        g.evaluate("(()=>{LWapp.from={name:'Start',lat:30.3119,lon:-95.4561}})()"); g.click('#m-loop'); t = time.time(); g.click('#plan'); g.wait_for_selector('#start', timeout=90000); print(f'loop from Conroe ({time.time() - t:.1f} s):', g.inner_text('#result')[:520].replace('\n', ' | ')); g.wait_for_timeout(4000); pic(g, 'loop')
    print('errors:', errs[:15]); b.close()
