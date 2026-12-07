#!/bin/sh
# Publish the app to Cloudflare Pages. Copies only the files the app needs (no raw map data or tools).
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${TMPDIR:-/tmp}/canbuddy-dist"
rm -rf "$OUT" && mkdir -p "$OUT"
cp -R "$ROOT/index.html" "$ROOT/sw.js" "$ROOT/manifest.webmanifest" "$ROOT/css" "$ROOT/js" "$ROOT/data" "$ROOT/icons" "$OUT/"
cat > "$OUT/_headers" <<'H'
/sw.js
  Cache-Control: no-cache
/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
H
cd "$(dirname "$OUT")"
"${WRANGLER:-npx wrangler}" pages deploy "$OUT" --project-name "${PROJECT:-can-buddy}" --branch main --commit-dirty=true
