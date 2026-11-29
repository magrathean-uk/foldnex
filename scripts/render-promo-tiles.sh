#!/usr/bin/env bash
# Render the two Chrome Web Store promotional tiles from store-assets/promo-src/.
#
#   CHROME=/path/to/chrome scripts/render-promo-tiles.sh
#
# Steps: crop the right-hand 2.3.0 popup from store-assets/source-captures/01-popup.png
# into promo-src/popup-2.3.png (rounded corners made transparent), take a headless
# Chrome screenshot of each template at device scale 1, then save both tiles as
# 24-bit RGB PNGs and check their sizes. Needs Python 3 with Pillow.
set -euo pipefail

: "${CHROME:?set CHROME to a Chrome or Chrome for Testing binary}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/store-assets/promo-src"
OUT="$ROOT/store-assets"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/foldnex-tiles.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

python3 - "$ROOT/store-assets/source-captures/01-popup.png" "$SRC/popup-2.3.png" <<'PY'
import sys
from PIL import Image, ImageDraw
# Right-hand popup inside the 2560x1600 compose canvas, including its hairline frame.
BOX = (1360, 84, 2160, 1516)
RADIUS = 28
src, dst = sys.argv[1:]
popup = Image.open(src).convert("RGB").crop(BOX)
mask = Image.new("L", popup.size, 0)
ImageDraw.Draw(mask).rounded_rectangle((0, 0, popup.width - 1, popup.height - 1), RADIUS, fill=255)
popup.putalpha(mask)
popup.save(dst, optimize=True)
PY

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
