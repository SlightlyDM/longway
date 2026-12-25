import http.server, threading, functools
from playwright.sync_api import sync_playwright
class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 8125), functools.partial(H, directory='/tmp/site')); threading.Thread(target=srv.serve_forever, daemon=True).start()
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
    c = b.new_context(viewport={'width': 390, 'height': 780}, device_scale_factor=1.5, has_touch=True, is_mobile=True, permissions=['geolocation'], geolocation={'latitude': 42.5063, 'longitude': 1.5218, 'accuracy': 8}); g = c.new_page(); errs = []
    g.on('pageerror', lambda e: errs.append(str(e))); g.goto('http://127.0.0.1:8125/'); g.wait_for_timeout(2500)
    T = lambda s: g.inner_text(s).replace('\n', ' | ')
    g.click('#open-to'); print('empty:', T('#hits'))
    for i, n in enumerate(['Soldeu', 'Ordino', 'Canillo', 'Soldeu']):
        if i: g.click('#open-to')
        g.fill('#q', n); g.wait_for_selector(f'#hits .hit >> text={n}'); g.wait_for_timeout(300); g.click(f'#hits .hit >> text={n}')
    g.click('#open-to'); print('after four picks (Soldeu twice):', T('#hits')); g.screenshot(path='/tmp/shots/r1.png')
    g.click('#hits .x >> nth=1'); print('removed second:', T('#hits')); g.click('#search .back')
    print('start list is separate:', end=' '); g.click('#open-from'); print(T('#hits')); g.click('#search .back')
    g.evaluate("LWapp.to=null"); g.reload(); g.wait_for_timeout(2500); print('chips after restart:', T('#recent')); g.screenshot(path='/tmp/shots/r2.png')
    g.click('#recent button >> nth=0'); print('tapped chip ->', T('#to-label')); g.click('#plan'); g.wait_for_selector('#start', timeout=20000); print('chips while planned hidden:', not g.is_visible('#recent')); g.click('#clear'); g.evaluate("document.querySelector('#recent')"); g.wait_for_timeout(300)
    # pin on the map
    cdp = c.new_cdp_session(g); cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': 200, 'y': 250}]}); g.wait_for_timeout(1100); cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
    g.wait_for_timeout(1500); print('pin:', T('#pin')); g.touchscreen.tap(120, 200); g.wait_for_timeout(500); print('tap elsewhere hides it:', not g.is_visible('#pin')); cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': 200, 'y': 250}]}); g.wait_for_timeout(1100); cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []}); g.wait_for_timeout(1500); g.click('#p-to'); g.wait_for_timeout(400); g.click('#open-to'); print('with pin:', T('#hits'))
    g.click('.wipe'); print('cleared:', T('#hits'), '| toast:', T('#toast')); g.click('#toast button'); print('undo:', T('#hits')); print('errors', errs); b.close()
