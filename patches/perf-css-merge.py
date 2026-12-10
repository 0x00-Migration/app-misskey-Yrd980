#!/usr/bin/env python3
"""Merge the Misskey frontend CSS into one file at packaging time.

Why: the timeline page loads 32 stylesheets. Their URLs are baked into
the JS chunks (__vite__css arrays) and injected as <link> tags while the
module graph executes. Measured in the Dopame VM, every cold stylesheet
fetch costs ~80ms regardless of size (first-hit scheduling in the
runtime/backend), so the 32-file wave adds roughly half a second before
first paint, while parsing all of the CSS costs only ~60ms in total.

This script (run on the build machine, after the frontend is built):

1. Concatenates every CSS file under assets/ into assets/dopame-all.css.
   Cascade order: manifest entry CSS first (boot/global styles), then
   files in order of first reference from the JS chunks, then the rest.
   Misskey component styles are scoped (data-v attributes), so their
   relative order does not matter; the boot/global CSS leads.
2. Rewrites each __vite__css array literal in the JS chunks to reference
   only the merged file. Repeated injections of the same URL are served
   from the renderer's cache.
3. Points every manifest entry's css list at the merged file too.

The original CSS files are left in place as a fallback: any reference
the patterns below miss keeps loading the original file. The merged
file lives in assets/, so relative url(...) references keep resolving.

Idempotent: a second run detects the already-rewritten arrays and exits.

Usage: perf-css-merge.py [frontend_vite_dir]
Default: runtime/upstream/built/_frontend_vite_
"""

import json
import re
import sys
from pathlib import Path

MERGED_NAME = 'dopame-all.css'
MERGED_REL = f'assets/{MERGED_NAME}'

CSS_REF_RE = re.compile(r'"assets/([^"]+\.css)"')
# Vite preload dependency arrays mix JS chunk names and CSS file names:
# ["scripts/a.js", "assets/b.css", "scripts/c.js", ...]. The preload
# helper injects a <link> for every .css entry.
STRING_ARRAY_RE = re.compile(r'\[(?:"[^"]+"(?:,"[^"]+")*)\]')


def rewrite_deps_array(match: re.Match) -> str:
    items = re.findall(r'"([^"]+)"', match.group(0))
    if not any(item.endswith('.css') for item in items):
        return match.group(0)
    out: list[str] = []
    merged_done = False
    for item in items:
        if item.endswith('.css'):
            if not merged_done:
                out.append(MERGED_REL)
                merged_done = True
            # further CSS entries are dropped: the merged file has them all
        else:
            out.append(item)
    return '[' + ','.join(f'"{item}"' for item in out) + ']'


def main() -> int:
    root = Path(sys.argv[1] if len(sys.argv) > 1 else 'runtime/upstream/built/_frontend_vite_')
    assets = root / 'assets'
    manifest_path = root / 'manifest.json'
    if not assets.is_dir() or not manifest_path.is_file():
        print(f'error: {root} does not look like a Misskey _frontend_vite_ dir', file=sys.stderr)
        return 1

    js_files = sorted(root.rglob('*.js'))
    manifest = json.loads(manifest_path.read_text(encoding='utf-8'))

    # Idempotence: if every CSS reference already points at the merged
    # file, there is nothing to do.
    refs: set[str] = set()
    for jf in js_files:
        refs.update(m.group(1) for m in CSS_REF_RE.finditer(jf.read_text(encoding='utf-8', errors='ignore')))
    if refs == {MERGED_NAME} and (assets / MERGED_NAME).is_file():
        print('already merged; nothing to do')
        return 0

    # Order: manifest entry CSS first, then first-reference order from
    # the JS chunks, then any remaining CSS files.
    ordered: list[str] = []

    def add(name: str) -> None:
        if name != MERGED_NAME and name not in ordered and (assets / name).is_file():
            ordered.append(name)

    for entry in manifest.values():
        if entry.get('isEntry'):
            for rel in entry.get('css') or []:
                add(Path(rel).name)
    for jf in js_files:
        for m in CSS_REF_RE.finditer(jf.read_text(encoding='utf-8', errors='ignore')):
            add(m.group(1))
    for path in sorted(assets.glob('*.css')):
        add(path.name)

    at_imports = 0
    parts: list[str] = []
    total_bytes = 0
    for name in ordered:
        text = (assets / name).read_text(encoding='utf-8', errors='ignore')
        at_imports += text.count('@import')
        total_bytes += len(text)
        parts.append(f'\n/* ==== {name} ==== */\n{text}')
    if at_imports:
        print(f'warning: {at_imports} @import statements in source CSS; '
              'mid-file @import is invalid and browsers will drop those rules')
    (assets / MERGED_NAME).write_text(''.join(parts), encoding='utf-8')

    replacements = 0
    changed_files = 0
    for jf in js_files:
        text = jf.read_text(encoding='utf-8', errors='ignore')
        new_text, n = STRING_ARRAY_RE.subn(rewrite_deps_array, text)
        # Count only arrays that actually changed.
        changed = sum(
            1 for before, after in zip(STRING_ARRAY_RE.findall(text), STRING_ARRAY_RE.findall(new_text)) if before != after
        )
        if changed:
            jf.write_text(new_text, encoding='utf-8')
            replacements += changed
            changed_files += 1

    manifest_changed = False
    for entry in manifest.values():
        if entry.get('css'):
            entry['css'] = [MERGED_REL]
            manifest_changed = True
    if manifest_changed:
        manifest_path.write_text(json.dumps(manifest, indent=2), encoding='utf-8')

    print(f'merged {len(ordered)} CSS files ({total_bytes / 1024:.0f} KiB) into {MERGED_REL}')
    print(f'rewrote {replacements} CSS arrays in {changed_files} JS files; '
          'original CSS files kept as fallback')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
