#!/usr/bin/env bash
# Builds @videowand/shared and @videowand/worker, deploys the production bundle,
# installs the wall-worker launcher into ~/Library/Application Support/videowand/bin (or --bin-dir)
# and sets up the LaunchAgent de.hochschule.wall-worker. Developer single-component script; the full
# install runs via deploy/mac/install-mac.sh.
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
LABEL="de.hochschule.wall-worker"
CONFIG_DIR="$HOME/Library/Application Support/wall-worker"
APP_DIR="$CONFIG_DIR/app"
STAGE_DIR="$CONFIG_DIR/app.new"
ENV_FILE="$CONFIG_DIR/worker.env"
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
require_cmd() {
  local cmd="$1"
  local hint="$2"
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "FEHLER: '$cmd' nicht gefunden. $hint" >&2
    exit 1
  fi
}

require_cmd node "Node.js 20+ installieren (z. B. nach /usr/local/bin/node)."
require_cmd pnpm "pnpm installieren (corepack enable oder npm install -g pnpm)."
require_cmd ffmpeg "Mit Homebrew installieren: brew install ffmpeg"
require_cmd ffprobe "Wird mit ffmpeg installiert: brew install ffmpeg"

if ! xcode-select -p >/dev/null 2>&1; then
  echo "FEHLER: Xcode Command Line Tools fehlen. Installieren mit: xcode-select --install" >&2
  exit 1
fi

NODE_BIN="$(command -v node)"
NODE_MAJOR="$("$NODE_BIN" -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "FEHLER: Node.js >= 20 erforderlich (gefunden: $("$NODE_BIN" -v) unter $NODE_BIN)." >&2
  exit 1
fi

if [ ! -d "$REPO/node_modules" ]; then
  echo "==> pnpm install --frozen-lockfile"
  pnpm --dir "$REPO" install --frozen-lockfile
fi

echo "==> Building @videowand/shared and @videowand/worker"
pnpm --dir "$REPO" --filter @videowand/shared build
pnpm --dir "$REPO" --filter @videowand/worker build

mkdir -p "$CONFIG_DIR" "$MEDIA_DIR" "$HOME/Library/Logs" "$HOME/Library/LaunchAgents"

echo "==> Deploying production bundle to $APP_DIR"
rm -rf "$STAGE_DIR"
pnpm --dir "$REPO" --filter @videowand/worker deploy --prod --legacy "$STAGE_DIR"
rm -rf "$APP_DIR"
mv "$STAGE_DIR" "$APP_DIR"

if ! "$NODE_BIN" -e "import('$APP_DIR/node_modules/sharp/lib/index.js')" >/dev/null 2>&1; then
  echo "==> sharp native module check failed, attempting rebuild inside $APP_DIR"
  if ! (cd "$APP_DIR" && pnpm rebuild sharp); then
    echo "WARNUNG: sharp konnte nicht automatisch neu gebaut werden. Bitte 'cd \"$APP_DIR\" && npm rebuild sharp' prüfen." >&2
  fi
fi

echo "==> Installing launcher $BIN_DIR/wall-worker"
LAUNCHER_TMP="$(mktemp)"
RENDERED_PLIST="$(mktemp)"
trap 'rm -f "$LAUNCHER_TMP" "$RENDERED_PLIST"' EXIT
cat > "$LAUNCHER_TMP" <<EOF
#!/usr/bin/env bash
set -euo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:\$PATH"
ENV_FILE="$ENV_FILE"
if [ -f "\$ENV_FILE" ]; then
  set -a
  # shellcheck disable=SC1090
  . "\$ENV_FILE"
  set +a
fi
exec "$NODE_BIN" "$APP_DIR/dist/index.js" "\$@"
EOF
chmod 755 "$LAUNCHER_TMP"

install_bin "$LAUNCHER_TMP" wall-worker

if [ ! -f "$ENV_FILE" ]; then
  echo "==> Writing env template $ENV_FILE"
  cat > "$ENV_FILE" <<EOF
WALL_SERVER_URL=https://wall.example.org
WALL_DEVICE_TOKEN=change-me-too
WALL_MEDIA_DIR=$MEDIA_DIR
# WALL_STORY_RENDER_MODE=immediate_throttled
# WALL_RENDER_WINDOW_START=01:00
# WALL_RENDER_WINDOW_END=06:00
# WALL_ENCODER=h264_videotoolbox
# WALL_FFMPEG_THREADS=2
# WALL_USE_TASKPOLICY=true
EOF
else
  echo "==> Keeping existing env file $ENV_FILE"
fi
chmod 600 "$ENV_FILE"

echo "==> Installing LaunchAgent $PLIST"
render_plist "$REPO/deploy/mac/$LABEL.plist" > "$RENDERED_PLIST"
plutil -lint "$RENDERED_PLIST" >/dev/null
install -m 644 "$RENDERED_PLIST" "$PLIST"

CONFIGURED=0
if (
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
  url="${WALL_SERVER_URL:-}"
  tok="${WALL_DEVICE_TOKEN:-}"
  [ -n "$url" ] && [ -n "$tok" ] &&
    [ "$url" != "https://wall.example.org" ] &&
    [ "$tok" != "change-me" ] &&
    [ "$tok" != "change-me-too" ]
); then
  CONFIGURED=1
fi

if [ "$CONFIGURED" -eq 1 ]; then
  echo "==> Loading LaunchAgent $LABEL"
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  launchctl bootstrap "$DOMAIN" "$PLIST"
  launchctl enable "$DOMAIN/$LABEL"
  echo "==> done. Log: tail -f ~/Library/Logs/wall-worker.log"
  echo "    Restart: launchctl kickstart -k $DOMAIN/$LABEL"
else
  echo "==> LaunchAgent installiert, aber nicht gestartet (WALL_SERVER_URL / WALL_DEVICE_TOKEN in $ENV_FILE noch nicht konfiguriert)."
  echo "    Danach starten mit: launchctl bootstrap $DOMAIN \"$PLIST\""
fi
