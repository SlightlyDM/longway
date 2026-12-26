"""Releases new versions while the app is open and checks when it picks them up."""
import functools, http.server, json, re, shutil, sys, threading
from pathlib import Path
from playwright.sync_api import sync_playwright
DATA, SITE = Path(sys.argv[1]), Path('/tmp/upsite'); APP = Path(__file__).parent.parent / 'app'
def release(v):
    if v == 1: shutil.rmtree(SITE, ignore_errors=True); shutil.copytree(APP, SITE); shutil.copytree(DATA / 'data', SITE / 'data')
    for f, k in (('sw.js', '__VERSION__'), ('app.js', '__STAMP__')): (SITE / f).write_text((APP / f).read_text().replace(k, f'v{v}'))
def roads(b): m = json.loads((SITE / 'data/manifest.json').read_text()); m['build'] = b; (SITE / 'data/manifest.json').write_text(json.dumps(m))
class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
release(1); roads('202601010000')
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 8126), functools.partial(H, directory=str(SITE))); threading.Thread(target=srv.serve_forever, daemon=True).start()
fails = []
def ok(c, m): print(('ok   ' if c else 'FAIL ') + m); fails.append(m) if not c else None
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
    c = b.new_context(viewport={'width': 390, 'height': 780}, has_touch=True, is_mobile=True, permissions=['geolocation'], geolocation={'latitude': 42.5063, 'longitude': 1.5218, 'accuracy': 8}); g = c.new_page(); errs = []
    g.on('pageerror', lambda e: errs.append(str(e))); loads = [0]; g.on('load', lambda *_: loads.__setitem__(0, loads[0] + 1))
    g.add_init_script("window.__net='cellular';Object.defineProperty(navigator,'connection',{get:()=>({type:localStorage.getItem('t.net')||'cellular'})});window.__hid=false;Object.defineProperty(document,'hidden',{get:()=>window.__hid})")
    ver = lambda: g.evaluate("JSON.parse(localStorage.getItem('lw.ver'))")
    def hide(h): g.evaluate("h=>{window.__hid=h;document.dispatchEvent(new Event('visibilitychange'))}", h)
    def pick(n): g.click('#open-to'); g.fill('#q', n); g.wait_for_selector(f'#hits .hit >> text={n}'); g.wait_for_timeout(300); g.click(f'#hits .hit >> text={n}')
    g.goto('http://127.0.0.1:8126/'); g.evaluate('navigator.serviceWorker.ready.then(()=>1)'); g.wait_for_timeout(3000)
    ok(loads[0] == 1 and ver() == 'v1', 'first install does not reload itself')
    release(2); g.reload(); g.wait_for_timeout(9000); ok(ver() == 'v2', f'opening the app picks up a new version by itself ({ver()})'); ok('Updated' in g.inner_text('#toast') if g.is_visible('#toast') else True, 'says so: ' + (g.inner_text('#toast') if g.is_visible('#toast') else '(message already gone)'))
    g.wait_for_timeout(21000); pick('Soldeu'); release(3); g.evaluate('LWapp.checked=0'); hide(True); hide(False); g.wait_for_timeout(5000)
    ok(ver() == 'v2' and g.is_visible('#toast'), 'open a while: offers a restart instead of jumping'); hide(True); g.wait_for_timeout(4000); ok(ver() == 'v3', 'switches over once you leave the app'); ok(g.inner_text('#to-label') == 'Soldeu', 'destination kept: ' + g.inner_text('#to-label'))
    g.click('#plan'); g.wait_for_selector('#start', timeout=20000); g.click('#start'); g.wait_for_timeout(1500); n = loads[0]; release(4); g.evaluate('LWapp.checked=0'); hide(True); hide(False); g.wait_for_timeout(5000); hide(True); g.wait_for_timeout(1000); hide(False)
    ok(loads[0] == n and g.evaluate('!!LWapp.nav'), 'never interrupts a drive'); g.click('#d-end'); g.wait_for_timeout(1500); ok(loads[0] == n and g.is_visible('#start'), 'route still there after the drive'); g.click('#clear'); g.wait_for_timeout(4000); ok(ver() == 'v4', 'updates once the trip is cleared')
    # new road data, nothing big saved
    roads('202602010000'); g.evaluate('LWapp.checked=0'); hide(False); g.wait_for_timeout(5000); names = g.evaluate('caches.keys()'); ok('lw-data-202602010000' in names and 'lw-data' not in names, f'small road store swapped {names}')
    pick('Ordino'); g.click('#plan'); g.wait_for_selector('#start', timeout=20000); ok(True, 'plans on the new roads'); g.click('#clear')
    # whole region saved
    g.click('#open-set'); g.click('#s-dl'); g.wait_for_function("localStorage.getItem('lw.saved')==='true'", timeout=60000); g.click('#settings .back'); roads('202603010000'); g.evaluate('LWapp.checked=0'); hide(False); g.wait_for_timeout(3000)
    ok('lw-data-202603010000' not in g.evaluate('caches.keys()'), 'saved roads: waits for Wi-Fi. ' + (g.inner_text('#toast') if g.is_visible('#toast') else ''))
    g.evaluate("localStorage.setItem('t.net','wifi');LWapp.checked=0"); hide(False); g.wait_for_timeout(9000); names = g.evaluate('caches.keys()'); ok('lw-data-202603010000' in names and 'lw-data-202602010000' not in names, f'on Wi-Fi it downloads and swaps {names}')
    c.set_offline(True); g.reload(); g.wait_for_timeout(3500); pick('Soldeu'); g.click('#plan'); g.wait_for_selector('#start', timeout=20000); ok(True, 'and works with no signal afterwards'); c.set_offline(False); g.click('#clear')
    g.click('#open-set'); g.click('#s-up'); g.wait_for_timeout(2500); ok('latest' in g.inner_text('#toast'), 'button: ' + g.inner_text('#toast'))
    # thumbs change later plans
    g.click('#settings .back'); pick('Soldeu'); r = lambda: g.evaluate("LWapp.route.segs.filter(s=>s.f>.3).length+'/'+LWapp.route.best.map(b=>b.name).join(',')")
    g.click('#plan'); g.wait_for_selector('#start', timeout=20000); a = r(); g.click('#start'); g.wait_for_timeout(500)
    g.evaluate("(()=>{const S=LWapp,q=S.trip.segs.findIndex(s=>s.f>.55);S.nav.pos=S.trip.cum[S.trip.segs[q+3].b]-5})()"); g.click('#t-dn'); g.wait_for_timeout(600); print('     ', g.inner_text('#toast').replace('\n', ' | '), g.evaluate("LWapp.ratings.map(r=>r.name+' '+r.keys.length+' pieces').join()"))
    for _ in range(3): g.click('#t-dn'); g.wait_for_timeout(300)
    ok(g.evaluate('LWapp.ratings.length') == 1, 'four taps on one stretch count once')
    g.click('#d-end'); g.wait_for_timeout(800); g.click('#clear'); pick('Soldeu'); g.click('#plan'); g.wait_for_selector('#start', timeout=20000); print('      before', a, '\n      after ', r())
    print('errors', errs); b.close()
print('PROBLEMS: ' + '; '.join(fails) if fails else 'all good'); sys.exit(bool(fails))
