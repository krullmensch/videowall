#!/usr/bin/env bash
# Rendert den Beispiel-Clip (raea) und schreibt mp4 + Poster nach apps/web/public/tutorial/.
# Voraussetzung: raea (~/.local/bin/raea), ffmpeg. Schrift: $HSBI_FONT_DIR (OTFs HSBILausanne-*.otf);
# Default: HSBI_Lausanne_OTFs.zip aus dem CD-Ordner, entpackt nach .fonts/ (gitignored, nie committen).
set -euo pipefail
cd "$(dirname "$0")"
OUT="../../apps/web/public/tutorial"
ZIP="${HSBI_FONT_ZIP:-$HOME/Library/Mobile Documents/com~apple~CloudDocs/FH Dokumente/Ressourcen/Corporate Design/Hausschrift/HSBI_Lausanne_OTFs.zip}"
if [ -z "${HSBI_FONT_DIR:-}" ]; then
  [ -d .fonts/HSBI_Lausanne_OTFs ] || unzip -oq "$ZIP" -d .fonts
  HSBI_FONT_DIR=".fonts/HSBI_Lausanne_OTFs"
fi
# raea liest Medien aus media/ (gitignored): Schrift + Logos dorthin spiegeln.
mkdir -p media/fonts media/assets out "$OUT"
for w in 300 500 800; do cp "$HSBI_FONT_DIR/HSBILausanne-$w.otf" media/fonts/; done
cp assets/*.svg media/assets/
raea render werkschau.tsx -o out/werkschau-full.mp4 --quality master
# 1720x960, H.264 High, yuv420p, 30 fps, ohne Ton, Zielgroesse <= 5 MB
ffmpeg -y -loglevel error -i out/werkschau-full.mp4 -vf scale=1720:960 -c:v libx264 -profile:v high \
  -pix_fmt yuv420p -r 30 -an -b:v "${KBPS:-2500}k" -maxrate "${KBPS:-2500}k" -bufsize 2400k -movflags +faststart "$OUT/werkschau.mp4"
# Poster: Frame 0 (Titel lesbar), 1720x960
raea render werkschau.tsx --frame 0 -o out/poster-full/ >/dev/null
ffmpeg -y -loglevel error -i out/poster-full/frame-00000.png -vf scale=1720:960 -q:v 4 -frames:v 1 "$OUT/werkschau-poster.jpg"
ls -l "$OUT/werkschau.mp4" "$OUT/werkschau-poster.jpg"
