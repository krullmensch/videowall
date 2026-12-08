#!/usr/bin/env bash
# Generates the test videos used by PlaybackEngineTests into this directory.
set -euo pipefail
cd "$(dirname "$0")"
FFMPEG="${FFMPEG:-ffmpeg}"

encode() { # name size fps seconds
  if [ -s "$1" ] && [ "${FORCE:-0}" != "1" ]; then return 0; fi
  "$FFMPEG" -hide_banner -loglevel error -y -f lavfi -i "testsrc2=size=$2:rate=$3:duration=$4" \
    -an -c:v libx264 -preset ultrafast -pix_fmt yuv420p "$1"
}

encode ok_3s.mp4 3240x1920 30 3
encode ok25_3s.mp4 3240x1920 25 3
encode wrongsize.mp4 1920x1080 30 2
# Truncated copy: the moov atom (written at the end) is missing, so the file cannot be opened.
head -c 4096 ok_3s.mp4 > broken.mp4
ls -l ok_3s.mp4 ok25_3s.mp4 wrongsize.mp4 broken.mp4
