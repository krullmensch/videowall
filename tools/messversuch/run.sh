#!/usr/bin/env bash
# Messversuch on the Mac mini: three phases of wall-player playback, measured via its JSON stats
# (every 5 s) and `top` (CPU/RAM every 5 s, no root needed).
#
#   run.sh            phase 1: playback only
#                     phase 2: playback + render quelle_4k -> 3240x1920 under `taskpolicy -b`
#                     phase 3: playback + the same render without taskpolicy (worst case)
#                     then auswerten.sh writes the report
#   run.sh sync       plays sync_3240x1920.mp4 until Ctrl-C (for photographing all three monitors)
#
# Env: PHASE_SECONDS (default 300), WARMUP_SECONDS (default 15), WALL_PLAYER (binary path),
#      MEDIA_DIR (default ./media), REPORT (report path), KEEP_RENDERS=1, FFMPEG.
# Stop the installed LaunchAgent first, otherwise two players announce the same NDI names:
#   launchctl bootout gui/$(id -u)/de.hochschule.wall-player
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
MEDIA_DIR="${MEDIA_DIR:-$HERE/media}"
PHASE_SECONDS="${PHASE_SECONDS:-300}"
WARMUP_SECONDS="${WARMUP_SECONDS:-15}"
FFMPEG="${FFMPEG:-ffmpeg}"
MODE="${1:-messung}"

die() { echo "run.sh: $*" >&2; exit 1; }

case "$MODE" in
  messung | sync) ;;
  *) die "usage: run.sh [messung|sync]" ;;
esac

if [ -n "${WALL_PLAYER:-}" ]; then
  PLAYER="$WALL_PLAYER"
elif command -v wall-player >/dev/null 2>&1; then
  PLAYER="$(command -v wall-player)"
elif [ -x "$HERE/../../player/.build/release/wall-player" ]; then
  PLAYER="$HERE/../../player/.build/release/wall-player"
else
  die "wall-player not found: install it (deploy/mac/install-player.sh), build player/ in release mode or set WALL_PLAYER"
fi
command -v "$FFMPEG" >/dev/null 2>&1 || die "ffmpeg not found (brew install ffmpeg)"
command -v taskpolicy >/dev/null 2>&1 || die "taskpolicy not found"
if pgrep -x wall-player >/dev/null 2>&1; then
  die "a wall-player is already running (LaunchAgent?). Stop it: launchctl bootout gui/$(id -u)/de.hochschule.wall-player"
fi
for video in sync_3240x1920.mp4 last_3240x1920.mp4 quelle_4k.mp4; do
  [ -s "$MEDIA_DIR/$video" ] || die "$MEDIA_DIR/$video missing, run make-testvideo.sh first"
done

RUN_DIR="$HERE/runs/$(date +%Y-%m-%d_%H%M%S)-$MODE"
mkdir -p "$RUN_DIR/media"

if [ "$MODE" = "sync" ]; then
  VIDEO=sync_3240x1920.mp4
else
  VIDEO=last_3240x1920.mp4
fi
# Hard link (no copy of several GB); falls back to a copy across volumes.
ln -f "$MEDIA_DIR/$VIDEO" "$RUN_DIR/media/$VIDEO" 2>/dev/null || cp "$MEDIA_DIR/$VIDEO" "$RUN_DIR/media/$VIDEO"
printf '{"items": ["%s"], "playNow": null, "revision": 1}\n' "$VIDEO" > "$RUN_DIR/media/playlist.json"
cat > "$RUN_DIR/config.json" <<EOF
{
  "mediaDir": "$RUN_DIR/media",
  "fallbackFile": null,
  "senderNames": ["WALL-1", "WALL-2", "WALL-3"],
  "rotations": ["cw", "cw", "cw"],
  "fps": 30,
  "statsIntervalSeconds": 5
}
EOF

if [ "$MODE" = "sync" ]; then
  echo "Playing $VIDEO on WALL-1..3. Photograph all three monitors in one shot (several photos),"
  echo "compare the frame numbers and note the difference in the report. Ctrl-C stops."
  exec "$PLAYER" --config "$RUN_DIR/config.json"
fi

PLAYER_PID=""
TOP_PID=""
RENDER_PID=""
cleanup() {
  set +e
  [ -n "$RENDER_PID" ] && kill -INT "$RENDER_PID" 2>/dev/null
  [ -n "$PLAYER_PID" ] && kill -TERM "$PLAYER_PID" 2>/dev/null
  [ -n "$TOP_PID" ] && kill "$TOP_PID" 2>/dev/null
  wait 2>/dev/null
}
trap cleanup EXIT
trap 'echo "run.sh: interrupted" >&2; exit 130' INT TERM

: > "$RUN_DIR/phases.tsv"
: > "$RUN_DIR/pids.tsv"
{
  echo "player=$PLAYER"
  echo "phaseSeconds=$PHASE_SECONDS"
  echo "host=$(scutil --get ComputerName 2>/dev/null || hostname)"
  echo "model=$(sysctl -n hw.model)"
  echo "cpu=$(sysctl -n machdep.cpu.brand_string 2>/dev/null || echo unknown)"
  echo "macos=$(sw_vers -productVersion)"
} > "$RUN_DIR/meta.txt"

top -l 0 -s 5 -stats pid,command,cpu,mem > "$RUN_DIR/top.log" 2>/dev/null &
TOP_PID=$!

"$PLAYER" --config "$RUN_DIR/config.json" > "$RUN_DIR/player.jsonl" 2> "$RUN_DIR/player.err" &
PLAYER_PID=$!
printf 'player\t%s\n' "$PLAYER_PID" >> "$RUN_DIR/pids.tsv"
echo "==> wall-player pid $PLAYER_PID, warm-up ${WARMUP_SECONDS}s, run dir $RUN_DIR"
sleep "$WARMUP_SECONDS"
kill -0 "$PLAYER_PID" 2>/dev/null || die "wall-player exited during warm-up, see $RUN_DIR/player.err"

run_phase() { # name render-mode(none|taskpolicy|plain)
  local name="$1" render="$2" start end
  start=$(date +%s)
  echo "==> phase $name (${PHASE_SECONDS}s, render: $render)"
  if [ "$render" != "none" ]; then
    # Loops the source so the render keeps running for the whole phase; speed= is the running average.
    set -- "$FFMPEG" -hide_banner -nostdin -loglevel error -nostats -y \
      -progress "$RUN_DIR/$name.progress" -stream_loop -1 -i "$MEDIA_DIR/quelle_4k.mp4" \
      -vf "scale=3240:1920:force_original_aspect_ratio=increase,crop=3240:1920" \
      -an -c:v h264_videotoolbox -b:v 40M "$RUN_DIR/$name-render.mp4"
    if [ "$render" = "taskpolicy" ]; then
      taskpolicy -b "$@" 2> "$RUN_DIR/$name-ffmpeg.err" &
    else
      "$@" 2> "$RUN_DIR/$name-ffmpeg.err" &
    fi
    RENDER_PID=$!
    printf 'ffmpeg-%s\t%s\n' "$name" "$RENDER_PID" >> "$RUN_DIR/pids.tsv"
  fi
  sleep "$PHASE_SECONDS"
  end=$(date +%s)
  if [ -n "$RENDER_PID" ]; then
    kill -0 "$RENDER_PID" 2>/dev/null || echo "WARNING: render exited early, see $RUN_DIR/$name-ffmpeg.err" >&2
    kill -INT "$RENDER_PID" 2>/dev/null || true
    wait "$RENDER_PID" 2>/dev/null || true
    RENDER_PID=""
    [ "${KEEP_RENDERS:-0}" = "1" ] || rm -f "$RUN_DIR/$name-render.mp4"
  fi
  kill -0 "$PLAYER_PID" 2>/dev/null || die "wall-player died during phase $name, see $RUN_DIR/player.err"
  printf '%s\t%s\t%s\t%s\n' "$name" "$start" "$end" "$render" >> "$RUN_DIR/phases.tsv"
}

run_phase 1-wiedergabe none
run_phase 2-render-taskpolicy taskpolicy
run_phase 3-render-ohne-taskpolicy plain

# One more stats interval so the last phase is covered by a stats line at or after its end.
sleep 6
kill -TERM "$PLAYER_PID"
wait "$PLAYER_PID" || die "wall-player exited with status $? on SIGTERM"
PLAYER_PID=""
kill "$TOP_PID" 2>/dev/null || true
wait "$TOP_PID" 2>/dev/null || true
TOP_PID=""

REPORT="${REPORT:-$HERE/ergebnis-$(date +%Y-%m-%d).md}"
"$HERE/auswerten.sh" "$RUN_DIR" "$REPORT"
