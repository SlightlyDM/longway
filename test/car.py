import functools, http.server, threading, xml.dom.minidom
from playwright.sync_api import sync_playwright
class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 8127), functools.partial(H, directory='/tmp/site')); threading.Thread(target=srv.serve_forever, daemon=True).start()
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
    for w in (390, 360):
        c = b.new_context(viewport={'width': w, 'height': 780}, device_scale_factor=1.5, has_touch=True, is_mobile=True, accept_downloads=True, permissions=['geolocation'], geolocation={'latitude': 42.5063, 'longitude': 1.5218, 'accuracy': 8}); g = c.new_page(); errs = []
        g.on('pageerror', lambda e: errs.append(str(e))); g.goto('http://127.0.0.1:8127/'); g.wait_for_timeout(2500)
        g.click('#open-to'); g.fill('#q', 'Sant Julià'); g.wait_for_selector('#hits .hit'); g.wait_for_timeout(400); g.click('#hits .hit >> nth=0'); g.click('#plan'); g.wait_for_selector('#start', timeout=20000); g.wait_for_timeout(1500); g.screenshot(path=f'/tmp/shots/c{w}.png')
        g.click('#tocar'); g.wait_for_timeout(300); g.screenshot(path=f'/tmp/shots/g{w}.png')
        with g.expect_download() as d: g.click('#car-go')
        f = d.value; f.save_as('/tmp/car.gpx'); x = xml.dom.minidom.parse('/tmp/car.gpx'); print(w, 'file:', f.suggested_filename, '| turns', len(x.getElementsByTagName('rtept')), '| toast:', g.inner_text('#toast').replace('\n', ' | '))
        with g.expect_download() as d: g.click('#tocar')
        print('   second time goes straight to the file:', d.value.suggested_filename); g.click('#toast button'); print('   help reopens the guide:', g.is_visible('#car-go')); g.click('#car .back')
        print('   overflow:', g.evaluate('document.documentElement.scrollWidth') > w, errs); g.click('#clear'); g.click('#m-loop'); g.click('#plan'); g.wait_for_selector('#start', timeout=20000)
        with g.expect_download() as d: g.click('#tocar')
        print('   loop file:', d.value.suggested_filename); c.close()
    b.close()
