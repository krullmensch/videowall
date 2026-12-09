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

Das kombinierte Installationsskript baut und installiert sowohl `wall-player` (`/usr/local/bin/wall-player`) als auch `wall-worker` (`/usr/local/bin/wall-worker`) inklusive der beiden LaunchAgents (`de.hochschule.wall-player` und `de.hochschule.wall-worker`):

```bash
deploy/mac/install-mac.sh \
  --server-url https://wall.example.org \
  --device-token '<DEVICE_TOKEN>'
```

Alternativ lassen sich Player und Worker getrennt über `deploy/mac/install-player.sh` bzw. `deploy/mac/install-worker.sh` installieren oder aktualisieren. Details zur Player-Konfiguration stehen in [player/README.md](player/README.md).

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
