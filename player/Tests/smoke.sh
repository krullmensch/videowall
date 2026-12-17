#!/usr/bin/env bash
# Smoke test: release build, play the ok_3s fixture for 6 s, SIGTERM, expect exit 0 and a stats line with sent > 100.
set -euo pipefail
PLAYER_DIR="$(cd "$(dirname "$0")/.." && pwd)"
FIXTURES="$PLAYER_DIR/Tests/WallPlayerCoreTests/Fixtures"

if [ ! -s "$FIXTURES/ok_3s.mp4" ]; then
  bash "$FIXTURES/make-fixtures.sh" >/dev/null
fi

swift build -c release --package-path "$PLAYER_DIR" >/dev/null
BIN="$(swift build -c release --package-path "$PLAYER_DIR" --show-bin-path)/wall-player"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/wall-player-smoke.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/media"
cp "$FIXTURES/ok_3s.mp4" "$WORK/media/"
echo '{"items": ["ok_3s.mp4"], "playNow": null, "revision": 1}' > "$WORK/media/playlist.json"
cat > "$WORK/config.json" <<EOF
{"mediaDir": "$WORK/media", "statsIntervalSeconds": 2}
EOF

"$BIN" --config "$WORK/config.json" > "$WORK/stdout.log" 2> "$WORK/stderr.log" &
PID=$!
sleep 6
kill -TERM "$PID"
STATUS=0
wait "$PID" || STATUS=$?

echo "--- stdout"; cat "$WORK/stdout.log"
echo "--- stderr"; cat "$WORK/stderr.log"

if [ "$STATUS" -ne 0 ]; then
  echo "FAIL: exit status $STATUS (expected 0)"; exit 1
fi
MAX_SENT="$(python3 - "$WORK/stdout.log" <<'PY'
import json, sys
best = -1
for line in open(sys.argv[1]):
    try:
        record = json.loads(line)
    except ValueError:
        continue
    if isinstance(record, dict) and "sent" in record:
        best = max(best, int(record["sent"]))
print(best)
PY
)"
if [ "$MAX_SENT" -le 100 ]; then
  echo "FAIL: no stats line with sent > 100 (max sent: $MAX_SENT)"; exit 1
fi
python3 - "$WORK/media/.player-status.json" <<'PY' || { echo "FAIL: .player-status.json missing, invalid, or lacks a valid sinkKind"; exit 1; }
import json, sys
status = json.load(open(sys.argv[1]))
assert status.get("sinkKind") in ("ndi", "null"), status.get("sinkKind")
PY
echo "PASS: exit 0, max sent = $MAX_SENT"
