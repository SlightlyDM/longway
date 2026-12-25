"""Packs the app plus a small sample area into a folder that runs anywhere, with a simulated drive."""
import sys, os, base64, json, shutil
data, out = sys.argv[1], sys.argv[2]
app = os.path.join(os.path.dirname(__file__), '../app')
shutil.rmtree(out, ignore_errors=True); shutil.copytree(app, out)
for f in ('sw.js', 'manifest.webmanifest', 'icon-512.png', 'icon-mask.png'): os.remove(f'{out}/{f}')
files = {}
for root, pre in ((data + '/data', 'data'), (app + '/fonts', 'fonts')):
    for d, _, fs in os.walk(root):
        for f in fs:
            p = os.path.join(d, f); k = pre + '/' + os.path.relpath(p, root)
            if '8192' in k or '256-511' in k: continue
            files[k] = base64.b64encode(open(p, 'rb').read()).decode()
shutil.rmtree(out + '/fonts')
with open(out + '/demo.js', 'w') as f:
    f.write('/* sample roads for the demo: Andorra, from OpenStreetMap */\nself.LW_DEMO = {\n  files: ' + json.dumps(files, separators=(',\n', ':')) + ''',
  setup(S, ui) {
    const tag = document.createElement('div'); tag.className = 'demo plan-only'; tag.textContent = 'Demo on Andorra’s mountain roads'; document.body.append(tag);
    S.from = { name: 'Andorra la Vella', lat: 42.5063, lon: 1.5218 }; S.to = { name: 'Soldeu', lat: 42.5765, lon: 1.6675 }; S.extra = 5;
    ui.labels(); ui.ends(); ui.place(S.from.lat, S.from.lon, 40); S.me = { lat: S.from.lat, lon: S.from.lon, heading: 40, t: Date.now() }; ui.plan();
  },
};
''')
s = open(out + '/index.html').read()
s = s.replace('<link rel="manifest" href="manifest.webmanifest">\n', '').replace('<script src="app.js"></script>', '<script src="demo.js"></script>\n<script src="app.js"></script>').replace('<title>Long Way</title>', '<title>Long Way demo</title>')
open(out + '/index.html', 'w').write(s)
open(out + '/app.css', 'a').write('.demo{position:fixed;left:12px;top:calc(78px + env(safe-area-inset-top));background:var(--yellow);color:#201800;font-weight:600;font-size:14px;border-radius:9px;padding:7px 11px 4px}\n')
print(sum(len(v) for v in files.values()) // 1024, 'KB of data')
