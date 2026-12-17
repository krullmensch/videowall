#!/usr/bin/env bash
# Builds wall-player (release), installs it to ~/Library/Application Support/videowand/bin (or --bin-dir)
# and (re)starts it as a LaunchAgent. Developer single-component script; the full install runs via
# deploy/mac/install-mac.sh. Re-running updates the binary and restarts the agent.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$SCRIPT_DIR/../.." && pwd)"
LABEL="de.hochschule.wall-player"
CONFIG_DIR="$HOME/Library/Application Support/wall-player"
CONFIG="$CONFIG_DIR/config.json"
MEDIA_DIR="$HOME/WallMedia"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"
BIN_DIR="$HOME/Library/Application Support/videowand/bin"

# shellcheck source=deploy/mac/lib.sh
. "$SCRIPT_DIR/lib.sh"
parse_bin_dir_args "$(basename "$0")" "$@"

if [ ! -f "/Library/NDI SDK for Apple/include/Processing.NDI.Lib.h" ] && [ -z "${NDI_SDK_DIR:-}" ]; then
  echo "WARNING: NDI SDK not found; the player will run but discard all frames (no NDI output)." >&2
fi

echo "==> swift build -c release"
swift build -c release --package-path "$REPO/player"
BUILT="$(swift build -c release --package-path "$REPO/player" --show-bin-path)/wall-player"

echo "==> installing $BIN_DIR/wall-player"
install_bin "$BUILT" wall-player

mkdir -p "$CONFIG_DIR" "$MEDIA_DIR" "$HOME/Library/Logs" "$HOME/Library/LaunchAgents"
if [ ! -f "$CONFIG" ]; then
  echo "==> writing config template $CONFIG"
  cat > "$CONFIG" <<EOF
{
  "mediaDir": "$MEDIA_DIR",
  "fallbackFile": null,
  "senderNames": ["WALL-1", "WALL-2", "WALL-3"],
  "rotations": ["cw", "cw", "cw"],
  "fps": 30,
  "statsIntervalSeconds": 10
}
EOF
else
  echo "==> keeping existing config $CONFIG"
fi
if [ ! -f "$MEDIA_DIR/playlist.json" ]; then
  echo '{"items": [], "playNow": null, "revision": 0}' > "$MEDIA_DIR/playlist.json"
fi

echo "==> installing LaunchAgent $PLIST"
RENDERED="$(mktemp)"
trap 'rm -f "$RENDERED"' EXIT
render_plist "$REPO/deploy/mac/$LABEL.plist" > "$RENDERED"
plutil -lint "$RENDERED" >/dev/null
install -m 644 "$RENDERED" "$PLIST"

launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
launchctl bootstrap "$DOMAIN" "$PLIST"
launchctl enable "$DOMAIN/$LABEL"

echo "==> done. Log: tail -f ~/Library/Logs/wall-player.log"
echo "    Restart: launchctl kickstart -k $DOMAIN/$LABEL"
