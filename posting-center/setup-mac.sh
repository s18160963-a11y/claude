#!/bin/bash
# One-time setup on Kobe's Mac. Safe to run again.
# Run from the posting-center folder:  bash setup-mac.sh
set -euo pipefail
cd "$(dirname "$0")"
SOCIAL="${APLYXA_SOCIAL:-$HOME/Claude/aplyxa-social}"
ADMIT_FONTS="$HOME/Claude/admit/public/assets/fonts"

echo "1. Checking tools"
command -v node >/dev/null || { echo "Node is missing. Install it with: brew install node"; exit 1; }
[ -x /opt/homebrew/bin/ffmpeg ] || command -v ffmpeg >/dev/null || { echo "ffmpeg is missing. Install it with: brew install ffmpeg"; exit 1; }
echo "   node $(node -v), ffmpeg ok"

echo "2. Installing the app's parts"
npm install --no-fund --no-audit
# Newer npm can skip Electron's own download step; run it if the app shell is missing.
[ -d node_modules/electron/dist ] || node node_modules/electron/install.js

echo "3. Fonts for the window (Aplyxa's own font files)"
mkdir -p ui/fonts
if [ -d "$ADMIT_FONTS" ]; then
  cp "$ADMIT_FONTS"/*.woff2 ui/fonts/ 2>/dev/null || true
  sed "s#file://$ADMIT_FONTS/##g" "$SOCIAL/tools/video-strip/fonts.css" > ui/fonts/fonts.css
  echo "   copied"
else
  echo "   Aplyxa font folder not found, the window will use system fonts"
fi

echo "4. Folders"
mkdir -p data/inbox sounds "$SOCIAL/higgsfield"
[ -f sounds/LICENSES.md ] || printf '# Sound sources and licenses\n\nOne line per file: file, where it came from, license, link.\n' > sounds/LICENSES.md

echo "5. App icon from the Aplyxa logo"
if [ ! -f build/icon.icns ]; then
  mkdir -p build/icon.iconset
  for s in 16 32 64 128 256 512; do
    sips -z $s $s ui/logo.png --out build/icon.iconset/icon_${s}x${s}.png >/dev/null
    d=$((s*2)); sips -z $d $d ui/logo.png --out build/icon.iconset/icon_${s}x${s}@2x.png >/dev/null
  done
  iconutil -c icns build/icon.iconset -o build/icon.icns && rm -rf build/icon.iconset
fi

echo "6. Tests"
npm test

echo "Done. Start it with: npm start"
