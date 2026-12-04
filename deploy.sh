#!/bin/zsh
# Setzt eine neue Versionsnummer für app.js/style.css (Cache-Busting) und veröffentlicht auf GitHub Pages.
set -e
cd "$(dirname "$0")"
V=$(date +%Y%m%d%H%M%S)
sed -i '' -E "s/(app\.js|style\.css)\?v=[A-Za-z0-9-]+/\1?v=$V/g" index.html
node --check app.js
git add -A
git commit -q -m "${1:-Update} (v$V)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
git push -q
echo "veröffentlicht: v$V"
