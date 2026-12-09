#!/usr/bin/env bash
# Unified Mac mini installer: configures worker.env (optional) and installs both wall-player and wall-worker.
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
CONFIG_DIR="$HOME/Library/Application Support/wall-worker"
ENV_FILE="$CONFIG_DIR/worker.env"
MEDIA_DIR="$HOME/WallMedia"

SERVER_URL="${WALL_SERVER_URL:-}"
DEVICE_TOKEN="${WALL_DEVICE_TOKEN:-}"

usage() {
  cat <<EOF
Verwendung: $(basename "$0") [--server-url <URL>] [--device-token <TOKEN>]

Optionen:
  --server-url <URL>     Server-URL für wall-worker (alternativ Env WALL_SERVER_URL)
  --device-token <TOKEN> Device-Token für wall-worker (alternativ Env WALL_DEVICE_TOKEN)
  -h, --help             Diese Hilfe anzeigen
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --server-url)
      if [ $# -lt 2 ]; then
        echo "FEHLER: --server-url benötigt ein Argument." >&2
        exit 1
      fi
      SERVER_URL="$2"
      shift 2
      ;;
    --device-token)
      if [ $# -lt 2 ]; then
        echo "FEHLER: --device-token benötigt ein Argument." >&2
        exit 1
      fi
      DEVICE_TOKEN="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "FEHLER: Unbekannte Option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

upsert_env_key() {
  local file="$1"
  local key="$2"
  local val="$3"
  local tmp
  tmp="$(mktemp)"
  if [ -f "$file" ]; then
    grep -v "^${key}=" "$file" > "$tmp" || true
  fi
  printf '%s=%s\n' "$key" "$val" >> "$tmp"
  mv "$tmp" "$file"
}

if [ -n "$SERVER_URL" ] || [ -n "$DEVICE_TOKEN" ]; then
  mkdir -p "$CONFIG_DIR"
  if [ ! -f "$ENV_FILE" ]; then
    printf 'WALL_MEDIA_DIR=%s\n' "$MEDIA_DIR" > "$ENV_FILE"
  fi
  if [ -n "$SERVER_URL" ]; then
    upsert_env_key "$ENV_FILE" "WALL_SERVER_URL" "$SERVER_URL"
  fi
  if [ -n "$DEVICE_TOKEN" ]; then
    upsert_env_key "$ENV_FILE" "WALL_DEVICE_TOKEN" "$DEVICE_TOKEN"
  fi
  chmod 600 "$ENV_FILE"
  echo "==> $ENV_FILE aktualisiert (chmod 600)"
fi

echo "==> Installiere wall-player"
bash "$SCRIPT_DIR/install-player.sh"

echo "==> Installiere wall-worker"
bash "$SCRIPT_DIR/install-worker.sh"

echo "==> Mac-mini-Installation abgeschlossen."
