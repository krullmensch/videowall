# Videowand HSBI

System zur Einreichung, Moderation, Aufbereitung und synchronen Ausspielung von Inhalten auf der 3-Monitor-Videowand der HSBI. Die Wand besteht aus drei Hochformat-Monitoren (je 1080×1920) mit konfigurierbarer Stegbreite `bezelPx`. Das Bild wird von einem Mac mini über drei NDI-Sender `WALL-1..3` ausgegeben.

Beiträge werden über eine Web-Oberfläche eingereicht, das Team moderiert sie im Admin-Bereich, und der Mac mini rendert die freigegebenen Beiträge und spielt sie ab.

> **Installation und Betrieb:** Die vollständige Schritt-für-Schritt-Anleitung für Server und Mac mini steht in **[docs/INSTALLATION.md](docs/INSTALLATION.md)**.

## Architektur

| Komponente | Pfad | Verantwortung |
|---|---|---|
| Shared Types & Logik | `packages/shared/` | Typen, Wandgeometrie (`bezelPx`, Standard 99), Timeline-Validierung, Abspielzeitraum, API-Verträge, Instagram-Presets |
| Server & API | `apps/server/` | Fastify-API, SQLite (`better-sqlite3`), tus-Upload-Server, Moderation, Warteschlange, Vorschau-Proxy, Archiv-Export, Instagram-Anbindung |
| Web-Oberfläche | `apps/web/` | React-App: Upload-Studio, privater Status-Link, Admin-Dashboard, Datenschutzseite |
| Render-Worker | `apps/worker/` | `wall-worker` auf dem Mac mini: holt Playlist, Render- und Archiv-Jobs, rendert mit `ffmpeg` (`h264_videotoolbox` / `libx264`), schreibt `playlist.json` |
| Nativer NDI-Player | `player/` | `wall-player` (Swift/Metal/CoreImage): zerlegt `3240×1920`-Frames in drei gedrehte `1920×1080`-NDI-Streams `WALL-1..3` |
| Mac-Kontroll-App | `mac-app/` | `Videowand.app`: Installer, Updater, Status-Dashboard, Logs und Einstellungen; Menubar-Modus und `--cli` für SSH |
| Server-Deployment | `deploy/server/` | `Dockerfile`, `docker-compose.yml`, `.env.example` ([Anleitung](deploy/server/README.md)) |
| Mac-Deployment | `deploy/mac/` | `bootstrap.sh`, `install-mac.sh`, `build-control-app.sh`, Einzelskripte `install-player.sh` / `install-worker.sh`, LaunchAgent-Vorlagen |
| Messversuch | `tools/messversuch/` | NDI- und Lastmessung auf dem echten Mac mini ([Anleitung](tools/messversuch/README.md)) |
| Instagram-Gate | `tools/instagram/` | Live-Prüfung des Stories-Endpunkts ([Anleitung](tools/instagram/README.md)) |
| Tutorial-Clip | `tools/tutorial-clip/` | Rendert den Beispiel-Clip des Onboarding-Tutorials (nur für Maintainer, [Anleitung](tools/tutorial-clip/README.md)) |

## Funktionsüberblick

### Upload-Studio (`/`)

- **Wandvorschau:** Ein virtueller Canvas bildet die drei Monitore samt Stegen ab. Clips lassen sich direkt verschieben und drehen. Beim Bewegen rasten sie an Monitor- und Wandkanten, Mitten und anderen Clips ein; `Alt` schaltet das Einrasten ab, `Shift` rastet die Drehung in 15°-Schritten. Vorlagen verteilen ein Querformat über alle drei Monitore oder legen drei Hochformate nebeneinander.
- **Timeline mit drei Spuren:** Je Monitor eine Spur plus „alle“. Clips werden per Drag & Drop verteilt und getrimmt. Wird ein Clip über seine Länge hinaus verlängert, läuft er als Loop (mit Anzeige der Durchläufe); beim Trimmen am rechten Rand rastet die Länge auf ganze Loop-Durchläufe ein (`Alt` schaltet das ab). Dieses Loop-Snapping in der Timeline ist unabhängig vom Einrasten auf dem Canvas.
- **Abspielzeitraum:** Optionaler Zeitraum von/bis, in dem der Beitrag laufen soll.
- **Upload & Vorschau:** Wiederaufnehmbare Uploads per tus (bis 4 GB pro Datei). Videos, die der Browser nicht direkt abspielen kann, wandelt der Server in einen H.264-Vorschau-Proxy um; der Fortschritt wird angezeigt.
- **Onboarding-Tutorial:** Eine interaktive Tour in fünf Schritten mit einem Beispiel-Clip startet beim ersten Besuch automatisch und kann über den „?“-Knopf erneut aufgerufen werden.
- **Datenschutz:** Die Seite `/datenschutz` beschreibt die Aufbewahrungsfristen. Sie ist derzeit noch als Entwurf markiert (siehe [Go-Live-Checkliste](docs/INSTALLATION.md#6-go-live-checkliste)).

### Privater Status-Link (`/beitrag/:id`)

Nach dem Einreichen erhält man einen privaten Link, über den sich der Stand des Beitrags verfolgen lässt. Solange der Beitrag noch nicht freigegeben ist, kann er dort zurückgezogen werden.

### Admin-Dashboard (`/admin`)

- **Übersicht:** **Eingang** zum Freigeben oder Ablehnen neuer Beiträge (inkl. Anpassung des Abspielzeitraums), **Jetzt läuft** mit aktueller Ausspielung und nächstem Beitrag, **Beiträge** mit den Gruppen **Aktiv** (läuft auf der Wand; Reihenfolge, „Jetzt abspielen“, „Deaktivieren“) und **Inaktiv** (noch nicht gerendert oder aus der Wiedergabe genommen; „Aktivieren“) samt Render-Status.
- **Archiv & Abgelehnt:** Archiv-Export in den konfigurierten Archivordner und **Archiv leeren** (endgültiges Löschen archivierter und abgelehnter Beiträge).
- **Einstellungen:** Bildrate, Notfall-Beitrag, Renderfenster (Standard aus: freigegebene Beiträge werden sofort gerendert), Archiv-Zielordner, Drehrichtung je Monitor und **Live-Kalibrierung** mit Steg-Testbild auf der Wand.
- **Instagram Stories** (optional): Stories ausgewählter Konten werden automatisch abgeholt und zwischen die Beiträge eingestreut, wahlweise „3× Synchron“ oder „Mitte + geblurrte Seiten“ mit QR-Code-Overlay. Die Anmeldung läuft über Meta (Instagram Login oder, mit `IG_CONFIG_ID`, Unified Login).

### Nativer NDI-Player

`wall-player` gibt das Wandbild als drei synchrone NDI-Streams `WALL-1..3` aus. In `~/WallMedia/.player-status.json` meldet er unter anderem `sinkKind`: `ndi`, wenn er mit dem NDI SDK gebaut wurde, sonst `null` (Testmodus ohne Ausgabe). Details: [player/README.md](player/README.md).

### Mac-Kontroll- & Installer-App

`Videowand.app` installiert und aktualisiert Player und Worker in sieben Schritten, zeigt den Live-Status beider Dienste, eine Vorschau des Wandbilds und die Logs. Sie kann als Fenster oder in der Menüleiste laufen (`⌘M`) und lässt sich mit `--cli` ohne Oberfläche, z. B. per SSH, bedienen.

## Schnellstart & Installation

Ausführlich: **[docs/INSTALLATION.md](docs/INSTALLATION.md)**.

### Server

```bash
cd deploy/server
cp .env.example .env   # ADMIN_PASSWORD und DEVICE_TOKEN setzen (openssl rand -hex 32)
mkdir -p archive && sudo chown 1000:1000 archive   # ohne sudo, falls UID 1000 / root
docker compose up -d --build
curl http://localhost:3000/api/health   # {"ok":true}
```

`ADMIN_PASSWORD` wird nur beim ersten Start übernommen. Reverse Proxy, Instagram und Backup: [deploy/server/README.md](deploy/server/README.md).

### Mac mini

- **Empfohlen:** Repo auf den Mac mini kopieren und im Finder **`Install Videowand.command`** doppelklicken. Die App führt durch die Einrichtung.
- **Leerer Mac mini:**

  ```bash
  curl -fsSL https://raw.githubusercontent.com/krullmensch/videowall/main/deploy/mac/bootstrap.sh | bash
  ```

- **Per SSH ohne Fenster:**

  ```bash
  WALL_DEVICE_TOKEN='<DEVICE_TOKEN>' deploy/mac/install-mac.sh \
    --server-url https://wall.example.org --non-interactive
  ```

Alles wird ohne `sudo` nach `~/Library/Application Support/videowand/bin/` installiert und läuft über die LaunchAgents `de.hochschule.wall-player` und `de.hochschule.wall-worker`.

## Entwicklung & Tests

Voraussetzungen:

- Node.js 20 oder neuer und `pnpm` 12.26.0 (über `packageManager` in `package.json` festgelegt)
- `ffmpeg` und `ffprobe`
- Für `player/` und `mac-app/`: macOS 14+ mit Xcode oder den Command Line Tools (Swift 5.9+); optional das NDI SDK for Apple

```bash
pnpm install
pnpm build
pnpm typecheck
pnpm test

# Einzelne Workspaces
pnpm --filter @videowand/shared test
pnpm --filter @videowand/server test
pnpm --filter @videowand/web test
pnpm --filter @videowand/worker test

# Web-App im Entwicklungsmodus
pnpm --filter @videowand/web dev

# Native Mac-Komponenten (macOS)
swift test --package-path player
swift test --package-path mac-app
```

> **Hinweis für macOS mit Node 26:** Ein normales `pnpm install` kann auf macOS-Entwicklungsrechnern mit Node 26 daran scheitern, dass `node-gyp` das native Modul `better-sqlite3` von `apps/server` nicht bauen kann. Wer auf dem Mac nur an Worker und Web-App arbeitet, installiert gefiltert und lässt den Server aus:
>
> ```bash
> pnpm --filter @videowand/worker... --filter @videowand/web... --filter '{.}' install --frozen-lockfile
> ```
>
> Für die Server-Tests wird dann ein Rechner benötigt, auf dem `better-sqlite3` baut (z. B. mit Node 20).

## Hardware- & Externe Akzeptanz-Gates

Vor der Produktivnahme auf der Zielhardware sind zwei eigenständige Prüfungen vorgesehen:

1. **NDI- & Last-Messversuch auf dem Mac mini (`tools/messversuch/`)**
   Misst auf dem echten Mac mini mit NDI SDK und angeschlossenen BirdDogs die Synchronität der drei Ausgänge `WALL-1..3` (`./run.sh sync`) sowie die Framerate-Stabilität (`repeated`, `blackFrames`, `maxSliceMs`) bei reiner Wiedergabe und unter parallelem `ffmpeg`-Rendering. Details: [tools/messversuch/README.md](tools/messversuch/README.md).

2. **Instagram Stories API-Gate (`tools/instagram/`)**
   Prüft live, ob ein umgestelltes HSBI-Creator- oder Business-Konto den Endpunkt `GET /{ig-user-id}/stories` ausliefert (GO/NO-GO):

   ```bash
   IG_ACCESS_TOKEN='<Token>' node tools/instagram/verify-stories-endpoint.mjs
   ```

   Details, auch zum Unified Login: [tools/instagram/README.md](tools/instagram/README.md).
