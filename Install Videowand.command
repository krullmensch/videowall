#!/usr/bin/env bash
# Double-click launcher: builds Videowand.app if needed and opens it for this repo checkout.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP="$HOME/Applications/Videowand.app"
BIN="$APP/Contents/MacOS/VideowandApp"
MARKER="$APP/Contents/Resources/.built-commit"

wait_and_exit() {
  echo
  read -r -p "Zum Beenden Enter drücken …" _ || true
  exit "$1"
}

if ! xcode-select -p >/dev/null 2>&1; then
  xcode-select --install >/dev/null 2>&1 || true
  echo "Die Xcode Command Line Tools fehlen und werden jetzt installiert."
  echo "1. Im Dialog „Installieren“ klicken und die Lizenz bestätigen (dauert einige Minuten)."
  echo "2. Nach „Die Software wurde installiert“ dieses Fenster schließen und „Install Videowand.command“ erneut doppelklicken."
  echo "3. Bei Problemen: Terminal öffnen und „xcode-select --install“ ausführen."
  wait_and_exit 1
fi

HEAD_COMMIT="$(git -C "$REPO" rev-parse HEAD 2>/dev/null || echo unknown)"
BUILT_COMMIT=""
if [ -f "$MARKER" ]; then
  BUILT_COMMIT="$(tr -d '[:space:]' < "$MARKER")"
fi

if [ ! -x "$BIN" ] || [ "$BUILT_COMMIT" != "$HEAD_COMMIT" ]; then
  echo "Baue Videowand.app – das dauert beim ersten Mal einige Minuten …"
  if ! /bin/bash "$REPO/deploy/mac/build-control-app.sh"; then
    echo "FEHLER: Videowand.app konnte nicht gebaut werden (siehe Ausgabe oben)." >&2
    wait_and_exit 1
  fi
fi

open "$APP" --args --repo "$REPO"
