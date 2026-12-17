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

# Asks a running (now outdated) instance to quit politely – never force-killed, so an in-progress
# install can still show its quit confirmation – and waits up to 2 s before the new bundle is opened.
quit_stale_app() {
  if pgrep -x VideowandApp >/dev/null 2>&1; then
    echo "Beende die laufende (veraltete) Videowand-App …"
    osascript -e 'tell application id "de.hochschule.wall-control" to quit' >/dev/null 2>&1 || true
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      pgrep -x VideowandApp >/dev/null 2>&1 || break
      sleep 0.2
    done
  fi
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

REBUILT=0
if [ ! -x "$BIN" ] || [ "$BUILT_COMMIT" != "$HEAD_COMMIT" ]; then
  echo "Baue Videowand.app – das dauert beim ersten Mal einige Minuten …"
  if ! /bin/bash "$REPO/deploy/mac/build-control-app.sh"; then
    echo "FEHLER: Videowand.app konnte nicht gebaut werden (siehe Ausgabe oben)." >&2
    wait_and_exit 1
  fi
  REBUILT=1
fi

if [ "$REBUILT" = 1 ]; then quit_stale_app; fi
open "$APP" --args --repo "$REPO"
