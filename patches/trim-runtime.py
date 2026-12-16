#!/usr/bin/env python3
"""Trim the shipped Misskey runtime/upstream tree (idempotent).

Removes source maps, TypeScript declaration files, build metadata, unused
static assets and node_modules packages that the built backend never loads
externally (the rolldown bundle inlines almost everything; only native or
externalized modules and path-accessed emoji assets remain).

Run from the repository root: python3 patches/trim-runtime.py
"""
import json
import os
import pathlib
import shutil

ROOT = pathlib.Path(__file__).resolve().parent.parent
UPSTREAM = ROOT / "runtime" / "upstream"
BACKEND = UPSTREAM / "packages" / "backend"
NODE_MODULES = BACKEND / "node_modules"
PNPM = NODE_MODULES / ".pnpm"
KEEP_LOCALES = ("en-US", "ja-JP", "zh-CN", "zh-TW")

# Modules imported at runtime by the built backend (scanImports of
# packages/backend/built) plus modules used by src/server.ts via
# createRequire and path-accessed emoji assets.
KEEP_MODULES = [
    "@sentry/node",
    "@sentry/profiling-node",
    "@misskey-dev/emoji-assets",
    "file-type",
    "ioredis",
    "ipaddr.js",
    "pg",
    "re2",
    "reflect-metadata",
    "sharp",
    "js-yaml",
    "slacc",
    "slacc-linux-x64-gnu",
]


def remove(path: pathlib.Path) -> None:
    try:
        if path.is_symlink() or path.is_file():
            path.unlink()
        elif path.is_dir():
            shutil.rmtree(path)
    except FileNotFoundError:
        pass


def remove_extensions(root: pathlib.Path) -> int:
    removed = 0
    for dirpath, dirnames, filenames in os.walk(root):
        for name in filenames:
            if name.endswith((".map", ".d.ts", ".tsbuildinfo")):
                try:
                    (pathlib.Path(dirpath) / name).unlink()
                    removed += 1
                except FileNotFoundError:
                    pass
    return removed


def links_in(directory: pathlib.Path):
    result = []
    if not directory.is_dir():
        return result
    for entry in directory.iterdir():
        if entry.is_symlink():
            result.append(entry)
        elif entry.is_dir() and entry.name.startswith("@"):
            for child in entry.iterdir():
                if child.is_symlink():
                    result.append(child)
    return result


def target_pnpm_dir(link: pathlib.Path):
    try:
        real = pathlib.Path(os.path.realpath(link))
        rel = real.relative_to(PNPM)
    except Exception:
        return None
    first = rel.parts[0] if rel.parts else None
    if first and (PNPM / first).is_dir():
        return first
    return None


def prune_node_modules() -> None:
    if not PNPM.is_dir():
        return
    all_dirs = {p.name for p in PNPM.iterdir() if p.is_dir() and p.name != "node_modules"}
    queue = []
    for name in KEEP_MODULES:
        link = NODE_MODULES / name
        if link.exists() or link.is_symlink():
            target = target_pnpm_dir(link)
            if target:
                queue.append(target)
    reachable = set()
    while queue:
        current = queue.pop()
        if current in reachable:
            continue
        reachable.add(current)
        base = PNPM / current / "node_modules"
        for link in links_in(base):
            target = target_pnpm_dir(link)
            if target and target not in reachable:
                queue.append(target)

    removed = 0
    for entry in list(PNPM.iterdir()):
        if entry.name == "node_modules":
            continue
        if entry.name not in reachable:
            remove(entry)
            removed += 1

    # Remove top-level symlinks that point at pruned packages. Keep only the
    # runtime closure. Scoped directories are pruned entry by entry.
    for entry in list(NODE_MODULES.iterdir()):
        if entry.name in (".pnpm",):
            continue
        if entry.name in (".bin", ".modules.yaml", ".pnpm-workspace-state-v1.json", ".pnpm-workspace-state-v1.json"):
            remove(entry)
            continue
        if entry.is_symlink():
            name = entry.name
            if name not in KEEP_MODULES:
                entry.unlink()
            continue
        if entry.is_dir() and entry.name.startswith("@"):
            for child in list(entry.iterdir()):
                full = f"{entry.name}/{child.name}"
                if full not in KEEP_MODULES and child.is_symlink():
                    child.unlink()
            try:
                if not any(entry.iterdir()):
                    entry.rmdir()
            except OSError:
                pass
            continue
        if entry.is_dir() and entry.name not in ("@img", "@sentry", "@misskey-dev"):
            remove(entry)
        elif entry.is_file():
            remove(entry)

    # Prune .pnpm/node_modules symlinks whose targets are gone.
    pnpm_nm = PNPM / "node_modules"
    if pnpm_nm.is_dir():
        for entry in list(pnpm_nm.iterdir()):
            if entry.is_symlink():
                if not entry.exists():
                    entry.unlink()
            elif entry.is_dir() and entry.name.startswith("@"):
                for child in list(entry.iterdir()):
                    if child.is_symlink() and not child.exists():
                        child.unlink()
                try:
                    if not any(entry.iterdir()):
                        entry.rmdir()
                except OSError:
                    pass
    for lock in (PNPM / "lock.yaml",):
        remove(lock)
    print(f"pruned node_modules: {len(reachable)} pnpm packages kept, {removed} removed")


def trim_static() -> None:
    # /assets/locales/*.json (frontend fetches <lang>.<version>.json)
    locales = UPSTREAM / "built" / "_frontend_dist_" / "locales"
    if locales.is_dir():
        for entry in locales.iterdir():
            if not any(entry.name.startswith(lang + ".") for lang in KEEP_LOCALES):
                remove(entry)

    # Embed bundle: keep only the four shipped languages and shared dirs.
    embed = UPSTREAM / "built" / "_frontend_embed_vite_"
    if embed.is_dir():
        shared = {"assets", "loader", "scripts"}
        for entry in embed.iterdir():
            if entry.is_dir() and entry.name not in shared and entry.name not in KEEP_LOCALES:
                remove(entry)

    # Game-only client assets are not part of the core app.
    assets = UPSTREAM / "packages" / "frontend" / "assets"
    for name in ("drop-and-fusion", "reversi"):
        remove(assets / name)

    # i18n sources are build-time only; built frontend locale JSONs remain above.
    remove(UPSTREAM / "packages" / "i18n")
    for name in ("scripts", "README.md", "lib"):
        remove(BACKEND / name)


def dir_size(path: pathlib.Path) -> int:
    total = 0
    for dirpath, dirnames, filenames in os.walk(path):
        for name in filenames:
            try:
                total += os.path.getsize(os.path.join(dirpath, name))
            except OSError:
                pass
    return total


def main():
    before = dir_size(UPSTREAM)
    prune_node_modules()
    trim_static()
    removed = remove_extensions(UPSTREAM)
    after = dir_size(UPSTREAM)
    print(f"removed {removed} map/d.ts/tsbuildinfo files")
    print(f"runtime/upstream: {before / 1024 / 1024:.0f} MB -> {after / 1024 / 1024:.0f} MB")


if __name__ == "__main__":
    main()
