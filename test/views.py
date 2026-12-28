"""Pictures of the map alone, at places with hills. python views.py <site folder> name:lat,lon,zoom ..."""
import functools, http.server, os, sys, threading
from playwright.sync_api import sync_playwright
class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(H, directory=sys.argv[1])); threading.Thread(target=srv.serve_forever, daemon=True).start(); os.makedirs('/tmp/shots', exist_ok=True)
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']); g = b.new_context(viewport={'width': 390, 'height': 780}, device_scale_factor=2).new_page()
    for v in sys.argv[2:]:
        n, q = v.split(':'); la, lo, z = map(float, q.split(',')[:3]); night = n.endswith('night')
        g.add_init_script("localStorage.setItem('lw.view',JSON.stringify({lat:%f,lon:%f,z:%f}));localStorage.setItem('lw.ver','\"x\"');localStorage.setItem('lw.set',JSON.stringify({look:'%s'}))" % (la, lo, z, 'night' if night else 'day')); g.goto(f'http://127.0.0.1:{srv.server_port}/'); g.wait_for_timeout(5500); g.add_style_tag(content='#sheet,#top,#fabs,#toast{display:none!important}'); g.wait_for_timeout(300); g.screenshot(path=f'/tmp/shots/map_{n}.png')
    b.close()
