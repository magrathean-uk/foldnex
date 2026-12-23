#!/usr/bin/env bash
# Render the two Chrome Web Store promotional tiles from store-assets/promo-src/.
#
#   CHROME=/path/to/chrome scripts/render-promo-tiles.sh
#
# Steps: take a headless Chrome screenshot of each template at device scale 1, then
# save both tiles as 24-bit RGB PNGs and check their sizes. Needs Python 3 with Pillow.
# promo-src/popup-2.3.png is the source of the popup in the marquee. This script only
# reads it: the capture it was cut from has since been replaced.
set -euo pipefail

: "${CHROME:?set CHROME to a Chrome or Chrome for Testing binary}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/store-assets/promo-src"
OUT="$ROOT/store-assets"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/foldnex-tiles.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

render() { # template width height output
  "$CHROME" --headless=new --disable-gpu --hide-scrollbars --no-first-run \
    --no-default-browser-check --user-data-dir="$TMP/profile" \
    --force-device-scale-factor=1 --force-color-profile=srgb \
    --allow-file-access-from-files --virtual-time-budget=3000 \
    --window-size="$2,$3" --screenshot="$TMP/$1.png" \
    "file://$SRC/$1.html" >/dev/null 2>&1
  python3 - "$TMP/$1.png" "$OUT/$4" "$2" "$3" <<'PY'
import sys
from PIL import Image
src, dst, w, h = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
image = Image.open(src)
if image.size != (w, h):
    sys.exit(f"{src}: expected {w}x{h}, got {image.size[0]}x{image.size[1]}")
image.convert("RGB").save(dst, optimize=True)
check = Image.open(dst)
assert check.size == (w, h) and check.mode == "RGB", (check.size, check.mode)
print(f"{dst}: {w}x{h} {check.mode}")
PY
}

render marquee 1400 560 marquee-promo-1400x560.png
render small 440 280 small-promo-440x280.png
