#!/usr/bin/env bash
# Thin wrapper around `VideowandApp --cli` (single source of truth: mac-app/ InstallerPipeline).
# Builds ~/Applications/Videowand.app if missing or not built from the current repo HEAD, then
# hands every argument over, e.g.:
#   deploy/mac/install-mac.sh --server-url https://wall.example.org --device-token '<TOKEN>'
# Exit codes are those of `VideowandApp --cli` (0 ok, 1 error, 2 manual prerequisite such as Homebrew, 64 usage).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
APP="$HOME/Applications/Videowand.app"
BIN="$APP/Contents/MacOS/VideowandApp"
MARKER="$APP/Contents/Resources/.built-commit"

if ! xcode-select -p >/dev/null 2>&1; then
  echo "FEHLER: Xcode Command Line Tools fehlen. Installieren mit: xcode-select --install" >&2
  exit 1
fi

HEAD_COMMIT="$(git -C "$REPO_DIR" rev-parse HEAD 2>/dev/null || echo unknown)"
BUILT_COMMIT=""
if [ -f "$MARKER" ]; then
  BUILT_COMMIT="$(tr -d '[:space:]' < "$MARKER")"
fi

if [ ! -x "$BIN" ] || [ "$BUILT_COMMIT" != "$HEAD_COMMIT" ]; then
  echo "==> Baue Videowand.app ($HEAD_COMMIT)"
  /bin/bash "$SCRIPT_DIR/build-control-app.sh"
fi

# Headless/SSH calls always need the repo path (the GUI would remember it); skip when given or for help.
INJECT_REPO=1
for arg in "$@"; do
  case "$arg" in
    --repo|--repo=*|-h|--help) INJECT_REPO=0 ;;
  esac
done

if [ "$INJECT_REPO" -eq 1 ]; then
  exec "$BIN" --cli --repo "$REPO_DIR" "$@"
fi
exec "$BIN" --cli "$@"
