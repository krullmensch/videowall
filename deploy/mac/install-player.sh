#!/usr/bin/env bash
# Builds wall-player (release), installs it to /usr/local/bin and (re)starts it as a LaunchAgent.
# Run as the auto-login user on the Mac mini. Re-running updates the binary and restarts the agent.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
LABEL="de.hochschule.wall-player"
BIN_TARGET="/usr/local/bin/wall-player"
CONFIG_DIR="$HOME/Library/Application Support/wall-player"
CONFIG="$CONFIG_DIR/config.json"
MEDIA_DIR="$HOME/WallMedia"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"

if [ ! -f "/Library/NDI SDK for Apple/include/Processing.NDI.Lib.h" ] && [ -z "${NDI_SDK_DIR:-}" ]; then
  echo "WARNING: NDI SDK not found; the player will run but discard all frames (no NDI output)." >&2
fi

echo "==> swift build -c release"
swift build -c release --package-path "$REPO/player"
BUILT="$(swift build -c release --package-path "$REPO/player" --show-bin-path)/wall-player"

echo "==> installing $BIN_TARGET"
if [ -w "$(dirname "$BIN_TARGET")" ]; then
  install -m 755 "$BUILT" "$BIN_TARGET"
else
  sudo install -m 755 "$BUILT" "$BIN_TARGET"
fi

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
sed "s|__HOME__|$HOME|g" "$REPO/deploy/mac/$LABEL.plist" > "$PLIST"
plutil -lint "$PLIST" >/dev/null

launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
launchctl bootstrap "$DOMAIN" "$PLIST"
launchctl enable "$DOMAIN/$LABEL"

echo "==> done. Log: tail -f ~/Library/Logs/wall-player.log"
echo "    Restart: launchctl kickstart -k $DOMAIN/$LABEL"
