#!/bin/bash
# Store art for the Chrome Web Store, Edge Add-ons and Firefox AMO, rendered with the promo engine
# (demo/promo.cjs) from the demo/build/ inputs: five 1280x800 screenshots, a 440x280 small promo
# tile and a 1400x560 marquee, in demo/build/store/. Run after demo/prep.mjs (see `make store-assets`).
set -euo pipefail
cd "$(dirname "$0")/.."
out=demo/build/store
mkdir -p "$out"
still() { # <storyboard> <time> <png>
  node demo/promo.cjs "$1" --still "$2" --no-video --out "$out/tmp" >/dev/null
  # Chrome rejects PNGs with an alpha channel.
  convert "$out/tmp-still.png" -background white -alpha remove -alpha off "$3"
  rm -f "$out/tmp-still.png"
}
for i in 0 1 2 3 4; do
  still demo/store/screenshots.json $((i * 8 + 6)) "$out/screenshot-$((i + 1)).png"
done
still demo/store/tile.json 2 "$out/promo-small-440x280.png"
node demo/store/render-page.cjs demo/store/marquee.html 1400 560 "$out/tmp-still.png"
convert "$out/tmp-still.png" -background white -alpha remove -alpha off "$out/promo-marquee-1400x560.png"
rm -f "$out/tmp-still.png"
file "$out"/*.png
