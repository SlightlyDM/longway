import http.server, threading, functools, sys
from playwright.sync_api import sync_playwright
class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 8124), functools.partial(H, directory='/tmp/demo')); threading.Thread(target=srv.serve_forever, daemon=True).start()
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
    for name, vp, scheme in (('p', (360, 720), 'day'), ('n', (412, 860), 'night'), ('l', (844, 390), 'day')):
        c = b.new_context(viewport={'width': vp[0], 'height': vp[1]}, device_scale_factor=1.5, has_touch=True, is_mobile=True); g = c.new_page(); errs = []
        g.on('pageerror', lambda e: errs.append(str(e))); g.add_init_script(f"localStorage.setItem('lw.set', JSON.stringify({{look:'{scheme}'}}))")
        g.goto('http://127.0.0.1:8124/'); g.wait_for_selector('#start', timeout=25000); g.wait_for_timeout(1800); g.screenshot(path=f'/tmp/shots/d{name}1.png')
        print(name, 'widest', g.evaluate('document.documentElement.scrollWidth'), 'start visible', g.evaluate("(()=>{const r=document.getElementById('start').getBoundingClientRect();return r.bottom<=innerHeight})()"))
        g.click('#start'); g.click('#d-direct'); g.click('#d-direct'); g.click('#d-direct'); g.wait_for_timeout(26000)
        g.click('#d-direct'); g.wait_for_timeout(9000); g.screenshot(path=f'/tmp/shots/d{name}2.png'); print(errs, g.evaluate('LWapp.lastSaid')); c.close()
    b.close()
