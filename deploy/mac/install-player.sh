#!/usr/bin/env bash
# Builds wall-player (release), installs it to ~/Library/Application Support/videowand/bin (or --bin-dir)
# and (re)starts it as a LaunchAgent. Developer single-component script; the full install runs via
# deploy/mac/install-mac.sh. Re-running updates the binary and restarts the agent.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
LABEL="de.hochschule.wall-player"
CONFIG_DIR="$HOME/Library/Application Support/wall-player"
CONFIG="$CONFIG_DIR/config.json"
MEDIA_DIR="$HOME/WallMedia"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"
BIN_DIR="$HOME/Library/Application Support/videowand/bin"

while [ $# -gt 0 ]; do
  case "$1" in
    --bin-dir)
      if [ $# -lt 2 ] || [ -z "$2" ]; then
        echo "FEHLER: --bin-dir benötigt ein Argument." >&2
        exit 1
      fi
      BIN_DIR="$2"
      shift 2
      ;;
    --bin-dir=*)
      BIN_DIR="${1#--bin-dir=}"
      if [ -z "$BIN_DIR" ]; then
        echo "FEHLER: --bin-dir benötigt ein Argument." >&2
        exit 1
      fi
      shift
      ;;
    -h|--help)
      echo "Verwendung: $(basename "$0") [--bin-dir <PFAD>]"
      echo "  --bin-dir <PFAD>  Zielordner für den Launcher (Standard: ~/Library/Application Support/videowand/bin, ohne sudo)"
      exit 0
      ;;
    *)
      echo "FEHLER: Unbekannte Option: $1" >&2
      exit 1
      ;;
  esac
done

# Substitutes __HOME__ and __BIN_DIR__ literally (XML-escaped); safe for spaces, '&', '|' and '\' in paths.
render_plist() {
  HOME_VALUE="$HOME" BIN_VALUE="$BIN_DIR" awk '
    function replace_all(text, pattern, value,    out, pos) {
      out = ""
      while ((pos = index(text, pattern)) > 0) {
        out = out substr(text, 1, pos - 1) value
        text = substr(text, pos + length(pattern))
      }
      return out text
    }
    function xml_escape(text) {
      text = replace_all(text, "&", "&amp;")
      text = replace_all(text, "<", "&lt;")
      return replace_all(text, ">", "&gt;")
    }
    BEGIN { home = xml_escape(ENVIRON["HOME_VALUE"]); bin = xml_escape(ENVIRON["BIN_VALUE"]) }
    { line = replace_all($0, "__HOME__", home); print replace_all(line, "__BIN_DIR__", bin) }
  ' "$1"
}

# install_bin <src> <dest-name>: sudo-free for the default dir; sudo only if BIN_DIR is not creatable/writable.
install_bin() {
  if mkdir -p "$BIN_DIR" 2>/dev/null && [ -w "$BIN_DIR" ]; then
    install -m 755 "$1" "$BIN_DIR/$2"
  else
    echo "==> $BIN_DIR nicht beschreibbar, verwende sudo"
    sudo mkdir -p "$BIN_DIR"
    sudo install -m 755 "$1" "$BIN_DIR/$2"
  fi
}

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
