#!/usr/bin/env python3
"""Apply the Dopame runtime patches to Misskey's prebuilt runtime tree.

The repository ships the built Misskey runtime under runtime/upstream, so a
fresh clone can run `acdev build` without pnpm. This script makes every change
that used to be a manual edit in that built tree reproducible and idempotent:

  * patches/dopame-actions.js -> built frontend /vite/dopame-actions.js
  * patches/dopame-actions.js + gate wrapper -> public/gate-actions.js
  * patches/client-address.js -> backend/built/dopame-client-address.js and
    the import at the top of backend/built/entry.js
  * MkMenu guard CSS (.x9hZh pointer-events: none)
  * null guards for empty Chart.js datasets in the admin chart chunks

Run from the repository root: python3 patches/apply-runtime-patches.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
PATCHES = ROOT / "patches"
UPSTREAM = ROOT / "runtime" / "upstream"
FRONTEND = UPSTREAM / "built" / "_frontend_vite_"
BACKEND_BUILT = UPSTREAM / "packages" / "backend" / "built"

GATE_WRAPPER = """// Gate-page copy (generated from patches/dopame-actions.js): wrap handlers
// so loading.html does not navigate away mid-call, and wait for the backend
// to be ready before calling through (cold action calls).
try {
  const _dopameHandle = actions.handle.bind(actions);
  async function _dopameWaitForBackend() {
    if (typeof window.__dopameWhenReady === 'function') { await window.__dopameWhenReady(); return; }
    for (;;) {
      try {
        const r = await fetch('/__dopame_ready', { cache: 'no-store' });
        if (r.ok) { const j = await r.json(); if (j && j.ready) return; }
      } catch (e) {}
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  actions.handle = (name, handler) => _dopameHandle(name, async (args, call) => {
    window.__dopameBusy = (window.__dopameBusy || 0) + 1;
    try { await _dopameWaitForBackend(); return await handler(args, call); }
    finally { window.__dopameBusy = Math.max(0, (window.__dopameBusy || 1) - 1); }
  });
} catch (e) { console.error('gate wrap failed', e); }

"""


def copy_actions():
    src = PATCHES / "dopame-actions.js"
    dst = FRONTEND / "dopame-actions.js"
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_bytes(src.read_bytes())
    print("updated", dst.relative_to(ROOT))

    text = src.read_text(encoding="utf-8")
    marker = "function currentToken()"
    if marker not in text:
        raise SystemExit("cannot find currentToken() in patches/dopame-actions.js")
    gate = text.replace(marker, GATE_WRAPPER + marker, 1)
    public_gate = ROOT / "public" / "gate-actions.js"
    public_gate.parent.mkdir(parents=True, exist_ok=True)
    public_gate.write_text(gate, encoding="utf-8")
    print("updated", public_gate.relative_to(ROOT))


def patch_client_address():
    entry = BACKEND_BUILT / "entry.js"
    for name in ("client-address.js", "dopame-runtime-patch.js"):
        src = PATCHES / name
        dst = BACKEND_BUILT / ("dopame-client-address.js" if name == "client-address.js" else name)
        dst.write_bytes(src.read_bytes())
        print("updated", dst.relative_to(ROOT))
    text = entry.read_text(encoding="utf-8")
    imports = [
        'import "./dopame-client-address.js";\n',
        'import "./dopame-runtime-patch.js";\n',
    ]
    if not all(line in text for line in imports):
        body = text
        for line in imports:
            if body.startswith(line):
                body = body[len(line):]
        entry.write_text("".join(imports) + body, encoding="utf-8")
        print("patched entry.js imports")


def patch_css():
    assets = FRONTEND / "assets"
    rule = "\n/* Dopame runtime: MkMenu guard must not take clicks (clip-path is ignored by hit testing) */\n.x9hZh{pointer-events:none !important}\n"
    for css in sorted(assets.glob("*.css")):
        text = css.read_text(encoding="utf-8", errors="replace")
        if ".x9hZh{" in text and ".x9hZh{pointer-events:none" not in text:
            css.write_text(text + rule, encoding="utf-8")
            print("patched menu guard in", css.name)


CHART_REPLACEMENTS = [
    (
        "let t=e.dataset.data[e.dataIndex].v,n=",
        "let t=(e.dataset.data&&e.dataset.data[e.dataIndex]||{}).v||0,n=",
    ),
    (
        "e[0].dataset.data[e[0].dataIndex].d",
        "((e[0].dataset.data&&e[0].dataset.data[e[0].dataIndex]||{}).d||'')",
    ),
    (
        "e.dataset.data[e.dataIndex].v]",
        "((e.dataset.data&&e.dataset.data[e.dataIndex]||{}).v||0)]",
    ),
    (
        "e[0].dataset.data[e[0].dataIndex].x",
        "((e[0].dataset.data&&e[0].dataset.data[e[0].dataIndex]||{}).x||0)",
    ),
    (
        "label(e){let t=e.dataset.data[e.dataIndex],n=Math.round(t.y)+`%`;return`${t.d} ${n}`}",
        "label(e){let t=e.dataset.data&&e.dataset.data[e.dataIndex];if(!t)return'';let n=Math.round(t.y)+`%`;return`${t.d} ${n}`}",
    ),
    (
        "backgroundColor(e){let t=e.dataset.data[e.dataIndex],n=t.v,r=c(t.y);if(r===0)return g(o,0);{let e=n/r;return g(o,e)}}",
        "backgroundColor(e){let t=e.dataset.data&&e.dataset.data[e.dataIndex];if(!t)return'rgba(0,0,0,0)';let n=t.v,r=c(t.y)||0;if(r===0)return g(o,0);{let e=n/r;return g(o,e)}}",
    ),
    (
        "label(e){let t=e.dataset.data[e.dataIndex],n=c(t.y);return n===0?[`Active: ${t.v} (-%)`]:[`Active: ${t.v} (${Math.round(t.v/n*100)}%)`]}",
        "label(e){let t=e.dataset.data&&e.dataset.data[e.dataIndex];if(!t)return[''];let n=c(t.y)||0;return n===0?[`Active: ${t.v} (-%)`]:[`Active: ${t.v} (${Math.round(t.v/n*100)}%)`]}",
    ),
]


def patch_charts():
    changed = 0
    for js in sorted(FRONTEND.rglob("*.js")):
        text = js.read_text(encoding="utf-8", errors="replace")
        new = text
        for old, repl in CHART_REPLACEMENTS:
            if old in new:
                new = new.replace(old, repl)
        if new != text:
            js.write_text(new, encoding="utf-8")
            changed += 1
    print("patched chart guards in", changed, "chunks")


RELOAD_REPLACEMENTS = [
    (
        "function kt(e){e===void 0?(Ot.postMessage(null),window.location.reload()):(Ot.postMessage(e),window.location.href=e)}",
        "function kt(e){e===void 0?(Ot.postMessage(null),window.location.href='/app/misskey/loading.html'):(Ot.postMessage(e),window.location.href=e)}",
    ),
    (
        "t?(Ot.postMessage(null),window.location.href=t):kt()",
        "t&&t!=='/'?(Ot.postMessage(null),window.location.href=t):kt()",
    ),
    (
        "e.data===null?window.location.reload():window.location.href=e.data",
        "e.data===null?window.location.href='/app/misskey/loading.html':window.location.href=e.data",
    ),
]


def patch_reloads():
    changed = 0
    for js in sorted(FRONTEND.rglob("*.js")):
        text = js.read_text(encoding="utf-8", errors="replace")
        new = text
        for old, repl in RELOAD_REPLACEMENTS:
            if old in new:
                new = new.replace(old, repl)
        if new != text:
            js.write_text(new, encoding="utf-8")
            changed += 1
    print("patched soft reloads in", changed, "chunks")


def main():
    copy_actions()
    patch_client_address()
    patch_css()
    patch_charts()
    patch_reloads()
    print("runtime patches applied")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print("error:", exc, file=sys.stderr)
        raise
