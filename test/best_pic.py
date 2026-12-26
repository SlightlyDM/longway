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
        return g.evaluate("""(()=>{const r=LWapp.route,seen=new Set();let s=0,all=0,rep=0;const o=[];
          const key=q=>{const i=Math.floor((q.a+q.b)/2);return q.e};
          for(const q of r.segs){const x=r.tcum[q.b]-r.tcum[q.a],L=r.cum[q.b]-r.cum[q.a];all+=q.f*x;if(seen.has(q.e))rep+=L;else s+=q.f*x;seen.add(q.e);
            const st=r.steps.filter(k=>k.i<=q.a).pop(),n=(st&&st.road)||'?',l=o[o.length-1];if(l&&l[0]===n){l[1]+=L/1609;l[2]+=q.f*L/1609}else o.push([n,L/1609,q.f*L/1609])}
          return {avg:+(100*s/r.seconds).toFixed(1),avgAll:+(100*all/r.seconds).toFixed(1),min:Math.round(r.seconds/60),direct:Math.round(r.directSeconds/60),mi:Math.round(r.meters/1609),good:Math.round(r.funMeters/1609),repMi:+(rep/1609).toFixed(1),unk:+(r.unknownSurface/1609).toFixed(1),climb:Math.round(r.climb*3.281),roads:o.filter(x=>x[1]>.4).map(x=>x[0]+' '+x[1].toFixed(1)+'mi('+Math.round(100*x[2]/x[1])+')').join(' > ')}})()""")
    CW, LK, BA, ME, KE, WO = P('Camp Wood', 29.67), P('Leakey', 29.73), P('Bandera', 29.73), P('Medina', 29.8), P('Kerrville', 30.05), P('The Woodlands', 30.17)
    CP = P('Center Point', 29.94)
    for n, a, z in (('Medina to Camp Wood', ME, CW), ('Camp Wood to Medina', CW, ME), ('Bandera to Camp Wood', BA, CW), ('Center Point to Camp Wood', CP, CW), ('Bandera to Leakey', BA, LK)):
        for s, m in ((8, 75), (9, 90), (10, 120), (11, 150)):
            q = go(a, z, s); print('CHK', n, f'+{m}', q); g.wait_for_timeout(3500); pic(g, n.replace(' ', '') + str(m))
    b.close()
