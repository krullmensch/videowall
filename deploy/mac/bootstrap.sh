#!/usr/bin/env bash
# One-liner entry for a blank Mac mini: clones/updates the repo, builds Videowand.app and opens it.
#   curl -fsSL https://raw.githubusercontent.com/krullmensch/videowall/main/deploy/mac/bootstrap.sh | bash
# Overrides: VIDEOWAND_REPO_URL, VIDEOWAND_DIR (or --dir <PATH>).
set -euo pipefail

REPO_URL="${VIDEOWAND_REPO_URL:-https://github.com/krullmensch/videowall.git}"
TARGET_DIR="${VIDEOWAND_DIR:-$HOME/Videowand}"

while [ $# -gt 0 ]; do
  case "$1" in
    --dir)
      if [ $# -lt 2 ]; then echo "FEHLER: --dir benötigt ein Argument." >&2; exit 1; fi
      TARGET_DIR="$2"; shift 2 ;;
    --dir=*) TARGET_DIR="${1#--dir=}"; shift ;;
    -h|--help)
      echo "Verwendung: bootstrap.sh [--dir <PFAD>]  (Env: VIDEOWAND_REPO_URL, VIDEOWAND_DIR)"
      exit 0 ;;
    *) echo "FEHLER: Unbekannte Option: $1" >&2; exit 1 ;;
  esac
done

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
  echo "Die Xcode Command Line Tools fehlen und werden jetzt installiert." >&2
  echo "Im Dialog „Installieren“ klicken, abwarten und danach bootstrap.sh erneut starten." >&2
  exit 1
fi
if ! command -v git >/dev/null 2>&1; then
  echo "FEHLER: git nicht gefunden. Xcode Command Line Tools neu installieren: xcode-select --install" >&2
  exit 1
fi

if [ -d "$TARGET_DIR/.git" ]; then
  echo "==> Aktualisiere $TARGET_DIR"
  git -C "$TARGET_DIR" pull --ff-only
elif [ -e "$TARGET_DIR" ] && [ -n "$(ls -A "$TARGET_DIR" 2>/dev/null || true)" ]; then
  echo "FEHLER: $TARGET_DIR existiert und ist kein Git-Checkout. Anderen Ordner per VIDEOWAND_DIR wählen." >&2
  exit 1
else
  echo "==> Klone $REPO_URL nach $TARGET_DIR"
  git clone "$REPO_URL" "$TARGET_DIR"
fi

/bin/bash "$TARGET_DIR/deploy/mac/build-control-app.sh"
REBUILT=1  # bootstrap always rebuilds, so a running instance is always outdated
if [ "$REBUILT" = 1 ]; then quit_stale_app; fi
open "$HOME/Applications/Videowand.app" --args --repo "$TARGET_DIR"
