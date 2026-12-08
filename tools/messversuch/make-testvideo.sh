#!/usr/bin/env bash
# Generates the test videos for the Messversuch into tools/messversuch/media/ (git-ignored).
#
#   sync_3240x1920.mp4  frame number (7-segment) + moving bar in every third, for the sync photo
#   last_3240x1920.mp4  testsrc2 + noise (realistic load), H.264 via h264_videotoolbox
#   quelle_4k.mp4       3840x2160 render input for phases 2 and 3
#
# Env: DURATION_SECONDS (default 600), MEDIA_DIR, FFMPEG, FFPROBE, ENCODER (default h264_videotoolbox),
#      FORCE=1 to regenerate existing files.
# Needs no drawtext/freetype (Homebrew ffmpeg ships without it): digits are drawn with drawbox.
# Bash 3.2 compatible.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
MEDIA_DIR="${MEDIA_DIR:-$HERE/media}"
DURATION_SECONDS="${DURATION_SECONDS:-600}"
FFMPEG="${FFMPEG:-ffmpeg}"
FFPROBE="${FFPROBE:-ffprobe}"
ENCODER="${ENCODER:-h264_videotoolbox}"
FPS=30

mkdir -p "$MEDIA_DIR"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/messversuch.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

# Writes the filter chain for the sync video: per third a tinted background (red/green/blue = monitor
# 1/2/3), a 5-digit 7-segment frame counter and a yellow bar stepping through 30 slots once per second.
write_sync_filter() {
  local out="$1"
  local W=150 H=280 T=30 GAP=50 Y0=600 DIGITS=5
  # name x y w h digits-in-which-the-segment-is-off
  local segments="a 0 0 $W $T 1,4
b $((W - T)) 0 $T $((H / 2)) 5,6
c $((W - T)) $((H / 2)) $T $((H / 2)) 2
d 0 $((H - T)) $W $T 1,4,7
e 0 $((H / 2)) $T $((H / 2)) 1,3,4,5,7,9
f 0 0 $T $((H / 2)) 1,2,3,7
g 0 $((H / 2 - T / 2)) $W $T 0,1,7"
  local x0=$(((1080 - (DIGITS * W + (DIGITS - 1) * GAP)) / 2))
  local parts="" third=0 tint offset k digit_x divisor name sx sy sw sh off cond d p

  for tint in 0x500000 0x005000 0x000050; do
    offset=$((third * 1080))
    parts="$parts,drawbox=x=$offset:y=0:w=1080:h=1920:color=$tint:t=fill"
    k=0
    while [ "$k" -lt "$DIGITS" ]; do
      digit_x=$((offset + x0 + k * (W + GAP)))
      divisor=$((10 ** (DIGITS - 1 - k)))
      while read -r name sx sy sw sh off; do
        cond=""
        for d in $(echo "$off" | tr ',' ' '); do
          cond="${cond:+$cond+}eq(mod(floor(n/$divisor)\\,10)\\,$d)"
        done
        parts="$parts,drawbox=x=$((digit_x + sx)):y=$((Y0 + sy)):w=$sw:h=$sh:color=white:t=fill:enable='not($cond)'"
      done <<EOF
$segments
EOF
      k=$((k + 1))
    done
    p=0
    while [ "$p" -lt 30 ]; do
      parts="$parts,drawbox=x=$((offset + 45 + p * 33)):y=1200:w=30:h=200:color=yellow:t=fill:enable='eq(mod(n\\,30)\\,$p)'"
      p=$((p + 1))
    done
    # Static scale under the bar, so the bar position can be read off a photo.
    parts="$parts,drawbox=x=$((offset + 45)):y=1420:w=987:h=10:color=gray:t=fill"
    third=$((third + 1))
  done
  printf '%s\n' "${parts#,}" > "$out"
}

encode() { # name lavfi-source filter-file-or-empty bitrate
  local name="$1" source="$2" filter_file="$3" bitrate="$4"
  local target="$MEDIA_DIR/$name"
  if [ -s "$target" ] && [ "${FORCE:-0}" != "1" ]; then
    echo "==> $name exists (FORCE=1 regenerates it)"
    return 0
  fi
  echo "==> $name (${DURATION_SECONDS}s, $ENCODER, $bitrate)"
  if [ -n "$filter_file" ]; then
    "$FFMPEG" -hide_banner -nostdin -loglevel error -stats -y \
      -f lavfi -i "$source" -t "$DURATION_SECONDS" -/vf "$filter_file" \
      -an -c:v "$ENCODER" -b:v "$bitrate" -pix_fmt yuv420p -r "$FPS" "$WORK/$name"
  else
    "$FFMPEG" -hide_banner -nostdin -loglevel error -stats -y \
      -f lavfi -i "$source" -t "$DURATION_SECONDS" \
      -an -c:v "$ENCODER" -b:v "$bitrate" -pix_fmt yuv420p -r "$FPS" "$WORK/$name"
  fi
  mv "$WORK/$name" "$target"
}

check() { # name expected-width expected-height
  local file="$MEDIA_DIR/$1" info w h r dur
  info="$("$FFPROBE" -v error -select_streams v:0 -show_entries stream=width,height,avg_frame_rate \
    -show_entries format=duration -of default=noprint_wrappers=1 "$file")"
  w="$(echo "$info" | sed -n 's/^width=//p')"
  h="$(echo "$info" | sed -n 's/^height=//p')"
  r="$(echo "$info" | sed -n 's/^avg_frame_rate=//p')"
  dur="$(echo "$info" | sed -n 's/^duration=//p')"
  if [ "$w" != "$2" ] || [ "$h" != "$3" ] || [ "$r" != "30/1" ]; then
    echo "FAIL: $1 is ${w}x${h} @ $r, expected ${2}x${3} @ 30/1" >&2
    exit 1
  fi
  if ! awk -v d="$dur" -v want="$DURATION_SECONDS" 'BEGIN { exit !(d >= want - 0.5 && d <= want + 0.5) }'; then
    echo "FAIL: $1 lasts ${dur}s, expected ${DURATION_SECONDS}s (FORCE=1 to regenerate)" >&2
    exit 1
  fi
  echo "OK   $1: ${w}x${h} @ 30 fps, ${dur}s"
}

write_sync_filter "$WORK/sync.filter"
encode sync_3240x1920.mp4 "color=c=black:s=3240x1920:r=$FPS" "$WORK/sync.filter" 20M
# Noise keeps the material hard to compress, like real camera footage.
encode last_3240x1920.mp4 "testsrc2=s=3240x1920:r=$FPS,noise=alls=12:allf=t+u" "" 40M
encode quelle_4k.mp4 "testsrc2=s=3840x2160:r=$FPS,noise=alls=12:allf=t+u" "" 50M

check sync_3240x1920.mp4 3240 1920
check last_3240x1920.mp4 3240 1920
check quelle_4k.mp4 3840 2160
