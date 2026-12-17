# Videowand HSBI

System zur Einreichung, Moderation, geräteabhängigen Aufbereitung und synchronen Ausspielung von Inhalten für die 3-Monitor-Hochformat-Videowand (3 × 1080×1920, physische Stegbreite `bezelPx` konfigurierbar, Ausgabe über drei NDI-Sender `WALL-1..3`).

## Architektur

| Komponente | Pfad | Verantwortung |
|---|---|---|
| Shared Types & Logik | `packages/shared/` | Typen, Wandgeometrie (`bezelPx`), Timeline-Validierung, API-Verträge, Instagram-Presets |
| Server & API | `apps/server/` | Fastify-API, SQLite (`better-sqlite3`), tus-Upload-Server, Moderation, Queue, Archiv-Export, Instagram-Sync |
| Web-Oberfläche | `apps/web/` | Einreichungs-Editor mit Wandvorschau & Timeline, privater Status-Link, Admin-Dashboard (inkl. Kalibrierung & Instagram Stories) |
| Mac-Render-Worker | `apps/worker/` | Pollt Render- und Archiv-Jobs, rendert Timeline-Beiträge und Instagram-Stories mit `ffmpeg` (`h264_videotoolbox` / `libx264`), synchronisiert `playlist.json` |
| Nativer NDI-Player | `player/` | Swift/Metal/CoreImage-Player (`wall-player`), zerlegt `3240×1920`-Frames in drei gedrehte `1920×1080`-NDI-Streams (`WALL-1..3`) |

## Entwicklung & Tests

Voraussetzungen: Node.js 20+, `pnpm` (`12.x`), `ffmpeg`/`ffprobe`; für `player/` macOS 14+ mit Xcode / Swift 5.9+ (optional NDI SDK for Apple).

```bash
# Node-Abhängigkeiten installieren, bauen, prüfen und testen
pnpm install
pnpm build
pnpm typecheck
pnpm test

# Einzelne Workspaces
pnpm --filter @videowand/shared test
pnpm --filter @videowand/server test
pnpm --filter @videowand/web test
pnpm --filter @videowand/worker test

# Nativer Mac-Player (macOS)
cd player
swift test
```

Hinweis: Falls unter macOS `/usr/local/bin/node` (Node 20) vor einer anderen Installation benötigt wird, Befehle mit `PATH="/usr/local/bin:$PATH"` ausführen.

## Deployment

### 1. Server (Docker Compose)

Siehe [deploy/server/README.md](deploy/server/README.md).

```bash
cd deploy/server
cp .env.example .env   # ADMIN_PASSWORD, DEVICE_TOKEN, ggf. ARCHIVE_HOST_DIR und IG_* setzen
docker compose up -d --build
```

### 2. Mac mini (Player & Render-Worker)

Unterstützt werden Mac mini 2018 (Intel) und Apple Silicon unter macOS 14+. Es genügen die Xcode Command Line Tools; Homebrew wird für Node/ffmpeg benötigt und fehlt es, nennt die App den offiziellen Installationsbefehl. Alles wird **ohne `sudo`** nach `~/Library/Application Support/videowand/bin/` (`wall-player`, `wall-worker`) installiert, jeweils mit eigenem LaunchAgent (`de.hochschule.wall-player`, `de.hochschule.wall-worker`).

- **Doppelklick (empfohlen):** Repo auf den Mac mini kopieren bzw. klonen und im Finder `Install Videowand.command` doppelklicken. Fehlen die Command Line Tools, wird deren Installation angestoßen. Danach wird `~/Applications/Videowand.app` gebaut (nur beim ersten Mal bzw. nach Repo-Updates) und gestartet; die App führt durch die Installation in 7 Schritten und zeigt anschließend das Status-Dashboard.
- **Leerer Mac mini:** `deploy/mac/bootstrap.sh` klont/aktualisiert das Repo nach `~/Videowand` (`VIDEOWAND_DIR` bzw. `--dir`, Quelle über `VIDEOWAND_REPO_URL`), baut die App und öffnet sie:

  ```bash
  curl -fsSL https://raw.githubusercontent.com/krullmensch/videowall/main/deploy/mac/bootstrap.sh | bash
  ```

- **SSH / Skript (ohne Fenster):** `deploy/mac/install-mac.sh` ist ein dünner Wrapper um `VideowandApp --cli` (baut die App bei Bedarf selbst) und gibt dessen Exit-Code zurück (`0` ok, `1` Fehler, `2` Homebrew bzw. mit `--require-ndi` das NDI SDK fehlt). Das Token besser per Umgebungsvariable `WALL_DEVICE_TOKEN` übergeben, da Argumente per `ps` sichtbar sind:

  ```bash
  WALL_DEVICE_TOKEN='<DEVICE_TOKEN>' deploy/mac/install-mac.sh \
    --server-url https://wall.example.org --non-interactive
  ```

  Weitere Optionen (`--media-dir`, `--bin-dir`, `--skip-connection-test`, `--require-ndi`, `--verbose`): `deploy/mac/install-mac.sh --help`. Das Detail-Log liegt in `~/Library/Logs/wall-installer.log`.
- **Entwickler-Einzelskripte:** `deploy/mac/install-player.sh` bzw. `deploy/mac/install-worker.sh` bauen/installieren nur eine Komponente. Mit `--bin-dir <PFAD>` lässt sich ein anderer Zielordner wählen (`sudo` nur, falls dieser nicht beschreibbar ist). Details zur Player-Konfiguration: [player/README.md](player/README.md).

## Hardware- & Externe Akzeptanz-Gates

Vor bzw. bei der Produktivnahme auf Zielhardware sind zwei eigenständige Verifikations-Gates vorgesehen:

1. **Mac mini 2018 NDI- & Last-Messversuch (`tools/messversuch/`)**
   Misst auf der realen Mac-mini-Hardware mit NDI-SDK und angeschlossenen BirdDogs:
   - Synchronität der drei Ausgänge `WALL-1..3` (`./run.sh sync`)
   - Framerate-Stabilität (`repeated`, `blackFrames`, `maxSliceMs`) bei reiner Wiedergabe sowie unter parallelem `ffmpeg`-Rendering (`h264_videotoolbox`) mit und ohne `taskpolicy -b`.
   Details: [tools/messversuch/README.md](tools/messversuch/README.md).

2. **Instagram Stories API-Gate (`tools/instagram/`)**
   Prüft live gegen `graph.instagram.com`, ob umgestellte HSBI-Creator-/Business-Konten über *Instagram API with Instagram Login* den Endpunkt `GET /{ig-user-id}/stories` ausliefern (GO/NO-GO-Stop-Gate):
   ```bash
   IG_ACCESS_TOKEN='<Token>' node tools/instagram/verify-stories-endpoint.mjs
   ```
   Details: [tools/instagram/README.md](tools/instagram/README.md).
