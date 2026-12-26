import base64, io
from PIL import Image
from playwright.sync_api import sync_playwright
def pic(g, name):
    im = Image.open(io.BytesIO(g.screenshot())).convert('RGB'); o = io.BytesIO(); im.save(o, 'JPEG', quality=82); t = base64.b64encode(o.getvalue()).decode()
    for i in range(0, len(t), 4000): print(f'PIC {name} {i // 4000:03d} {t[i:i + 4000]}')
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
    c = b.new_context(viewport={'width': 390, 'height': 800}, device_scale_factor=2, has_touch=True, is_mobile=True, permissions=['geolocation'], geolocation={'latitude': 30.1658, 'longitude': -95.4613, 'accuracy': 8}, timezone_id='America/Chicago'); g = c.new_page()
    g.add_init_script("if(!localStorage.getItem('lw.set'))localStorage.setItem('lw.set', JSON.stringify({look:'day'}))"); g.goto('https://slightlydm.github.io/longway/'); g.wait_for_selector('.maplibregl-ctrl-attrib', timeout=60000); g.wait_for_timeout(5000)
    pl = g.evaluate("fetch('data/places.json').then(r=>r.json())"); P = lambda n, la: next({'name': q[0], 'lat': q[3], 'lon': q[2]} for q in pl if q[0] == n and abs(q[3] - la) < .4 and -100.6 < q[2] < -95)
    def go(a, z, s, loop=False):
        g.evaluate("([a,z,s,l])=>{const S=LWapp;S.mode=l?'loop':'go';S.from=a;S.to=z;if(l)S.loop=s;else S.extra=s;S.toward='';S.route=null;const r=document.getElementById('go-row'),k=r.querySelector('#start');if(k)k.remove();const b=document.getElementById('plan');b.hidden=false;b.click()}", [a, z, s, loop]); g.wait_for_selector('#start', timeout=90000)
        return g.evaluate("(()=>{const r=LWapp.route;let s=0,t=0;const o=[];for(const q of r.segs){const x=r.tcum[q.b]-r.tcum[q.a];s+=q.f*x}for(const k of r.steps)if(k.road&&(!o.length||o[o.length-1]!==k.road))o.push(k.road);return [Math.round(s/r.seconds*1000)/10,Math.round(r.seconds/60),Math.round(r.directSeconds/60),Math.round(r.meters/1609),Math.round(r.funMeters/1609),(r.unknownSurface/1609).toFixed(1),(r.gravel/1609).toFixed(1),o.join(' > ')]})()")
    CW, LK, BA, ME, KE, WO = P('Camp Wood', 29.67), P('Leakey', 29.73), P('Bandera', 29.73), P('Medina', 29.8), P('Kerrville', 30.05), P('The Woodlands', 30.17)
    print('home to Bandera', go(WO, BA, 0)[:5]); print('home to Camp Wood', go(WO, CW, 0)[:5])
    for n, a, z in (('Bandera to Camp Wood', BA, CW), ('Medina to Camp Wood', ME, CW), ('Kerrville to Camp Wood', KE, CW), ('Bandera to Leakey', BA, LK)):
        for s, m in ((8, 75), (9, 90), (10, 120), (11, 150)): print(n, f'+{m}', go(a, z, s))
    for n, a in (('Camp Wood', CW), ('Leakey', LK)): print('loop', n, go(a, None, 8, True)); g.wait_for_timeout(6000); pic(g, 'loop' + n.split()[0])
    for s, k in ((9, 'b90'), (10, 'b120')): go(BA, CW, s); g.wait_for_timeout(6000); pic(g, k)
    b.close()
