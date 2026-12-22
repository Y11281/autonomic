"""Package the verified Vite production build as one self-contained file:// HTML.
Usage: <managed-python> scripts/build_offline.py <new-output-html>
The output must be a new file (normally the publish_artifact staging path).
"""
from __future__ import annotations

import base64
import json
import re
import sys
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"
IMAGE_NAMES = (
    "hero-twin.webp", "scene-lines.webp", "scene-robot.webp",
    "scene-warehouse.webp", "screen-datawall.webp", "screen-control.webp",
)

def uri(path: Path, mime: str) -> str:
    assert path.is_file() and path.stat().st_size, f"Missing asset: {path}"
    return f"data:{mime};base64," + base64.b64encode(path.read_bytes()).decode("ascii")

def main(out: Path) -> None:
    if out.exists():
        raise FileExistsError(f"Refusing to overwrite {out}")
    assert out.parent.is_dir(), out.parent
    index = (DIST / "index.html").read_text(encoding="utf-8")
    js_files = list((DIST / "assets").glob("index-*.js"))
    css_files = list((DIST / "assets").glob("index-*.css"))
    assert len(js_files) == len(css_files) == 1, "Expected one JS and one CSS bundle"
    js_path, css_path = js_files[0], css_files[0]
    script = js_path.read_text(encoding="utf-8")
    style = css_path.read_text(encoding="utf-8")
    # This Vite build is a self-contained ESM entry without static or dynamic imports.
    assert not re.search(r"(?:^|[;\n])\s*(?:import|export)\b|\bimport\s*\(", script)
    expected = 'function ra(n){return`./${n}`}'
    assert script.count(expected) == 1, "Vite asset() helper changed; review the bundle"
    images = {f"images/{name}": uri(DIST / "images" / name, "image/webp") for name in IMAGE_NAMES}
    script = "const __offlineAssets=" + json.dumps(images, ensure_ascii=True, separators=(",", ":")) + ";\n" + script.replace(
        expected, 'function ra(n){return __offlineAssets[n]||`./${n}`}', 1
    )
    # Prevent an embedded JS literal from terminating its containing HTML tag.
    script = re.sub(r"</script", r"<\\/script", script, flags=re.I)

    font_urls = set(re.findall(r"url\(([^)]+)\)", style))
    assert font_urls and all(".woff" in x for x in font_urls), font_urls
    for raw in font_urls:
        ref = raw.strip().strip('"\'')
        file = (css_path.parent / ref).resolve()
        assert file.parent == css_path.parent.resolve(), ref
        mime = "font/woff2" if ref.endswith(".woff2") else "font/woff"
        style = style.replace(f"url({raw})", 'url("' + uri(file, mime) + '")')
    assert not re.search(r"url\((?:['\"]?)(?:\./|https?://)", style)
    style = re.sub(r"</style", r"<\\/style", style, flags=re.I)
    favicon = uri(DIST / "favicon.svg", "image/svg+xml")
    index, n1 = re.subn(r'<link rel="icon" type="image/svg\+xml" href="\./favicon\.svg"\s*/>',
                        '<link rel="icon" type="image/svg+xml" href="' + favicon + '" />', index)
    index, n2 = re.subn(r'<script type="module" crossorigin src="\./assets/index-[^"<>]+\.js"></script>',
                        '', index)
    index, n3 = re.subn(r'<link rel="stylesheet" crossorigin href="\./assets/index-[^"<>]+\.css">',
                        lambda _: '<style>\n' + style + '\n</style>', index)
    assert (n1, n2, n3) == (1, 1, 1), (n1, n2, n3)
    index, body_count = re.subn(r'</body>', lambda _: '<script>\n' + script + '\n</script>\n  </body>', index, flags=re.I)
    assert body_count == 1
    assert 'src="./assets/' not in index and 'href="./assets/' not in index
    assert '<script type="module"' not in index
    assert all(index.count(f"images/{name}") == 2 for name in IMAGE_NAMES)  # key + content path in bundle
    assert index.count("data:image/webp;base64,") == len(IMAGE_NAMES)
    assert index.count("data:font/") == len(font_urls)
    class Tags(HTMLParser):
        def __init__(self) -> None:
            super().__init__(); self.scripts = 0; self.styles = 0
        def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
            self.scripts += tag == "script"; self.styles += tag == "style"
    tags = Tags(); tags.feed(index)
    assert (tags.scripts, tags.styles) == (1, 1), (tags.scripts, tags.styles)
    out.write_text(index, encoding="utf-8")
    checked = out.read_text(encoding="utf-8")
    assert checked == index and checked.count("</script>") == 1 and checked.count("</style>") == 1
    print(json.dumps({"output": str(out), "bytes": out.stat().st_size,
                      "images": len(images), "font_files": len(font_urls),
                      "inline_script": True, "external_runtime_assets": False}, ensure_ascii=False))

if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Usage: build_offline.py <new-output-html>")
    main(Path(sys.argv[1]).resolve())
