#!/bin/bash
# Rebuilds public/og-preview-2.mp4 and public/og-preview-2.jpg from preview.html (needs Google Chrome and /opt/homebrew/bin/ffmpeg).
# Run from anywhere: bash design-source/og/build.sh
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$HERE/../../public"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
FFMPEG=/opt/homebrew/bin/ffmpeg
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# 180 frames = 6 s at 30 fps; frame 180 would equal frame 0, so the loop is seamless.
render() {
  "$CHROME" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=1 \
    --window-size=1200,630 --virtual-time-budget=4000 --user-data-dir="$TMP/profile-$1" \
    --screenshot="$TMP/$(printf 'f%03d' "$1").png" "file://$HERE/preview.html#f=$1" >/dev/null 2>&1
}
export -f render; export CHROME TMP HERE
# at most 2 headless Chrome processes at once; each exits after its screenshot and the trap removes the profiles
seq 0 179 | xargs -P 2 -I{} bash -c 'render {}'

"$FFMPEG" -y -loglevel error -framerate 30 -i "$TMP/f%03d.png" -an -c:v libx264 -preset veryslow \
  -crf 24 -tune animation -pix_fmt yuv420p -profile:v high -movflags +faststart "$OUT/og-preview-2.mp4"
"$FFMPEG" -y -loglevel error -i "$TMP/f000.png" -q:v 2 "$OUT/og-preview-2.jpg"
ls -l "$OUT/og-preview-2.mp4" "$OUT/og-preview-2.jpg"
