#!/usr/bin/env python3
"""Build a single-file HandSpeak preview: inline the built JS/CSS (and latin
fonts as data URIs) into dist/index.html -> ~/workspace/HandSpeak-Preview.html.
Typed-text signing works from file://; camera/model assets are not inlined.
Run after: cd client && npx vite build --base ./
"""
import base64
import pathlib
import re

root = pathlib.Path(__file__).resolve().parent.parent
dist = root / "client" / "dist"
html = (dist / "index.html").read_text()

css_match = re.search(r'<link rel="stylesheet"[^>]*href="\./(assets/[^"]+\.css)"[^>]*>', html)
js_match = re.search(r'<script type="module"[^>]*src="\./(assets/[^"]+\.js)"[^>]*></script>', html)
assert css_match and js_match, "built asset tags not found — build first"

css = (dist / css_match.group(1)).read_text()
# Inline latin fonts only; other subsets fall back gracefully.
def font_uri(m: re.Match) -> str:
    name = m.group(1)
    if "latin" not in name:
        return m.group(0)
    data = base64.b64encode((dist / "assets" / name).read_bytes()).decode()
    return f"url(data:font/woff2;base64,{data})"

css = re.sub(r"url\(\./([A-Za-z0-9._-]+\.woff2)\)", font_uri, css)
css = re.sub(r"url\(([A-Za-z0-9._-]+\.woff2)\)", font_uri, css)

js = (dist / js_match.group(1)).read_text().replace("</script", "<\\/script")
# Inline the real-anatomy hand GLBs so the single file works from file://
hands = ""
for var, name in [("__HAND_L__", "hand-L.glb"), ("__HAND_R__", "hand-R.glb")]:
    data = base64.b64encode((root / "client" / "public" / "models" / name).read_bytes()).decode()
    hands += f'window.{var}="data:model/gltf-binary;base64,{data}";'
html = html.replace(css_match.group(0), f"<style>{css}</style>")
html = html.replace(js_match.group(0), f'<script>{hands}</script><script type="module">{js}</script>')

out = pathlib.Path.home() / "workspace" / "HandSpeak-Preview.html"
out.write_text(html)
print(f"wrote {out} ({out.stat().st_size // 1024} KiB)")
