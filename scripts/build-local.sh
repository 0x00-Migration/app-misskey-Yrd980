#!/bin/sh
# Reproducible local build: re-apply the runtime patches, trim unused files,
# then run acdev check/build. Run inside Linux (WSL or the build VM) from the
# repository root or scripts/. Requires python3, acdev and bun on PATH.
set -eu
cd "$(dirname "$0")/.."
python3 patches/apply-runtime-patches.py
python3 patches/trim-runtime.py
acdev check --platform linux
acdev build
