# Videowand Hochschule – Mac-Installer & Kontroll-App (Design)

Stand: 2026-12-17 · Status: Entwurf zur Freigabe · Umfang: Eigenständiges Projekt (Erweiterung zu [2026-12-08-videowall-design.md](2026-12-08-videowall-design.md))

---

## 1. Absicht und Warum

Auf dem Mac mini der Hochschule laufen heute zwei Dienste vollständig headless als LaunchAgents:
- `wall-player` ([main.swift](../../../player/Sources/wall-player/main.swift)): nativer Swift-Player, liest `~/WallMedia/playlist.json` und speist drei NDI-Sender (`WALL-1..3`), schreibt regelmäßig `.player-status.json` und `.player-preview.jpg` ins Medienverzeichnis.
- `wall-worker` ([index.ts](../../../apps/worker/src/index.ts)): Node.js-Render- und Sync-Dienst, holt Render-Aufträge, Playlists und schickt Heartbeats per Device-Token an `wall-server`.

Die bisherige Einrichtung erfolgt über reine Bash-Skripte ([install-mac.sh](../../../deploy/mac/install-mac.sh), [install-player.sh](../../../deploy/mac/install-player.sh), [install-worker.sh](../../../deploy/mac/install-worker.sh)). Das erzeugt im Betrieb und bei der Erstinstallation vermeidbare Reibung:
- Fehlende Voraussetzungen (`xcode-select`, Homebrew, Node >= 20, `pnpm`, `ffmpeg`/`ffprobe`, optional `NDI SDK for Apple`) brechen mitten im Skript mit rohen Shell-Fehlern ab.
- Die Installation schreibt nach `/usr/local/bin` und verlangt dadurch `sudo`.
- Im Terminal ist nicht sofort erkennbar, welcher Installationsschritt gerade läuft, wie lange er dauert und welche Schritte noch anstehen.
- Im Fehlerfall gibt es entweder zu viel rohen Build-Output (`swift build`, `pnpm`) oder zu wenig Kontext für Nicht-Entwickler:innen.
- Nach der Installation gibt es keine lokale Übersicht über den laufenden Zustand von Player, NDI, aktuellem Clip, Worker und Serververbindung – selbst ein einfacher Neustart oder Log-Blick erfordert Terminal-Kommandos (`launchctl kickstart`, `tail -f`).

**Ziel:** Eine native macOS-App (`Videowand.app`), die **geführten All-in-One-Installer** und **kompaktes Kontrollzentrum** in einem Werkzeug vereint:
- klarer Schritt-für-Schritt-Fortschritt (was läuft gerade, was steht noch an),
- zweistufiges Logging (kompakt & verständlich als Standard, detailliertes Roh-Log zum Debuggen per Umschalter),
- nahtloser Wechsel zwischen normalem Dock-Fenster und platzsparender macOS-Menubar (`NSStatusItem` + Popover) im Alltag.

---

## 2. Ziele, Nicht-Ziele, Anti-Ziele

### Ziele
- **Einfacher Start nach Weg B (Nutzerentscheidung):** Start aus dem Repo (Doppelklick auf `Install Videowand.command`) oder per optionalem 1-Zeilen-Bootstrap (`deploy/mac/bootstrap.sh`). Voraussetzung auf einem nackten Mac sind nur die Xcode Command Line Tools (`swift build`); `Videowand.app` startet seine UI, **bevor** Homebrew, Node.js, `pnpm` oder `ffmpeg` installiert sind.
- **Transparente Schrittliste:** Jeder Installations- oder Update-Lauf zeigt alle 7 Schritte samt Status (`ausstehend`, `läuft`, `erledigt`, `Warnung`, `Fehler`, `übersprungen`), Laufzeit und klarer Markierung, welche Schritte noch folgen.
- **Geführte Abhängigkeits-Installation:** Fehlende Pakete (`node >= 20`, `pnpm`, `ffmpeg`/`ffprobe`) werden automatisch per Homebrew installiert; fehlt Homebrew selbst, bietet die App eine geführte Terminal-Aktion mit Re-Check; fehlt das optionale `NDI SDK for Apple`, erscheint eine klare Warnung inkl. Download-Link und Re-Check ohne Abbruch der übrigen Installation.
- **Kein `sudo` im Standardpfad (Call):** Binaries und Launcher landen im User-Pfad `~/Library/Application Support/videowand/bin/` statt `/usr/local/bin`.
- **2-Stufen-Logging für Installation und Betrieb:**
  - *Kompakt (Standard):* verständliche Statusereignisse, Schrittfortschritt und strukturierte Fehlerkarten mit Ursache und konkretem Lösungsvorschlag.
  - *Detail (umschaltbar):* vollständiger Roh-Output (`swift`, `pnpm`, `brew`, `launchctl`, `wall-player.log`, `wall-worker.log`) mit Suche, Auto-Scroll, Token-redigiertem Diagnose-Export („Kopieren“) und Direktzugriff auf `~/Library/Logs/`.
- **Kompaktes Kontrollzentrum nach Installation (Nutzerentscheidung – Rolle A):** Anzeige von Player-Status, NDI-Aktivität vs. `NullSink`, aktuellem Clip/Fortschritt, lokalem Live-Vorschaubild (`.player-preview.jpg`), Worker-Status, Server-Verbindungstest und Speicherbelegung; Aktionen für Start/Stop/Neustart, Bearbeitung der lokalen Konfiguration (`worker.env` und `config.json`) sowie Update/Neuinstallation.
- **Fenster ↔ Menubar-Modus (Nutzerentscheidung):** Per Klick (und optional beim Fensterschließen) verschwindet die App aus Dock und Fensterfläche in die macOS-Menubar (`NSStatusItem` mit Ampel-Icon + Quick-Popover) und lässt sich jederzeit zurück ins Fenster holen.
- **Idiomatisches dunkles SwiftUI-Design (Nutzerentscheidung):** Ruhige, dunkle Studio-Anmutung in Anlehnung an die Webapp ([styles.css](../../../apps/web/src/styles.css)), umgesetzt mit nativen SwiftUI-Bordmitteln und macOS-Systemmaterialien – bewusst **ohne** Nachbau der exakten Webapp-CSS-Design-Tokens.
- **Headless-/SSH-Kompatibilität (Call):** `WallControlCore` (`InstallerPipeline`) ist die alleinige Quelle der 7-Schritt-Installationslogik; `deploy/mac/install-mac.sh` wird zum dünnen Wrapper auf `VideowandApp --cli` und nutzt dieselben Pfade und Plist-Templates.

### Nicht-Ziele (v1)
- Keine signierte/notarisierte `.dmg`- oder Universal-Binary-Distribution über GitHub Releases (Nutzerentscheidung: Weg B).
- Keine Upload-, Timeline-, Moderations- oder Instagram-Admin-Funktionen in der Mac-App (diese bleiben in `apps/web`).
- Keine Änderungen an der Wiedergabe-Engine (`PlaybackEngine`, `FrameSlicer`, `NDISink`) oder der Render-/Sync-Logik von `wall-worker` (`BeitragRenderer`, `StoryRenderer`, `PlaylistSyncManager`) (Call). Ausdrücklich im Scope sind ausschließlich zwei winzige, rein additive, abwärtskompatible Status-Erweiterungen (`.worker-status.json` im Worker und `sinkKind` in `.player-status.json`, siehe Abschnitt 5.5).
- Kein vollautomatischer Download des proprietären `NDI SDK for Apple` (erfordert Hersteller-Download von `ndi.video`) und kein stilles automatisches `sudo` für Homebrew oder `pmset`.
- Keine Verwaltung des Docker-Servers (`deploy/server/`).

### Anti-Ziele
- Schließen oder Absturz von `Videowand.app` darf niemals die laufende Videowand stoppen (`wall-player` und `wall-worker` laufen weiter als eigenständige LaunchAgents).
- Spürbare CPU-, GPU- oder RAM-Last durch die Kontroll-App auf dem Mac mini 2018 (Intel UHD 630) neben 3× NDI und `ffmpeg`-Rendering.
- `WALL_DEVICE_TOKEN`, `Authorization: Bearer ...`-Header oder `--device-token`-Werte im Klartext in UI-Logs, Detail-Logs, Diagnose-Export oder `~/Library/Logs/wall-installer.log`.
- Harter Abbruch der gesamten Installation wegen fehlender optionaler Elemente (z. B. NDI SDK oder noch nicht gesetzter `pmset`-Energiesparoptionen).

---

## 3. Rahmenbedingungen & Kompatibilität

- **Ziel-Hardware & OS:** Mac mini 2018 (Intel `x86_64`, macOS Sonoma 14.6.1) sowie Apple Silicon (`arm64`, macOS 14+). Swift-Package-Zielplattform: `.macOS(.v14)` mit `swift-tools-version: 5.9`.
- **Kindprozess-PATH:** Jeder von App oder Skript gestartete Prozess erhält explizit:
  `PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`
  (deckt sowohl Apple Silicon `/opt/homebrew/bin` als auch Intel `/usr/local/bin` ab).
- **Dateipfade & Rückwärtskompatibilität (Call):**
  Bestehende Konfigurationen und Medienverzeichnisse bleiben unverändert kompatibel; lediglich der Installationsort der Binaries wandert für `sudo`-Freiheit in den User-Kontext:

| Zweck | Pfad | Kompatibilität |
|---|---|---|
| Player-Konfiguration | `~/Library/Application Support/wall-player/config.json` | unverändert |
| Worker-Environment | `~/Library/Application Support/wall-worker/worker.env` (`chmod 600`) | unverändert |
| Worker-Produktionsbundle | `~/Library/Application Support/wall-worker/app/` | unverändert |
| Medienordner & Statusdateien | `~/WallMedia/` (`playlist.json`, `.player-status.json`, `.player-preview.jpg`, `.worker-status.json`) | unverändert + additive `.worker-status.json` (konfigurierbar über `config.json` / `worker.env`) |
| Binaries & Launcher (neu) | `~/Library/Application Support/videowand/bin/wall-player` & `wall-worker` | ersetzt `/usr/local/bin/wall-*` ohne `sudo` |
| App-Einstellungen | `~/Library/Application Support/videowand/control-settings.json` | neu (u. a. `repoPath`, Fenster-/Menubar-Option) |
| App-Bundle | `~/Applications/Videowand.app` | neu (ad-hoc signiert) |
| LaunchAgents | `~/Library/LaunchAgents/de.hochschule.wall-player.plist`, `de.hochschule.wall-worker.plist`, optional `de.hochschule.wall-control.plist` | gleiche Labels; bei Neuinstall sauber via `launchctl bootout` + `bootstrap` umgestellt |
| Logs | `~/Library/Logs/wall-player.log`, `wall-worker.log`, `wall-installer.log` | Player/Worker unverändert; Installer-Log neu |

- **Migration von Alt-Installationen (Call):** Da LaunchAgents absolute Pfade auf `~/Library/Application Support/videowand/bin/wall-*` verwenden, sind laufende Dienste niemals von alten `/usr/local/bin`-Dateien betroffen. Existieren dennoch `/usr/local/bin/wall-player` oder `/usr/local/bin/wall-worker`: sind sie ohne `sudo` schreibbar, entfernt der Installer sie automatisch; andernfalls zeigen Schritt 6/7 eine nicht-blockierende Warnung mit kopierbarem Aufräum-Befehl (`sudo rm -f /usr/local/bin/wall-player /usr/local/bin/wall-worker`) analog zu `pmset`. `--bin-dir` bleibt eine reine CLI-/Skript-Option; die GUI installiert stets `sudo`-frei nach `~/Library/Application Support/videowand/bin`.
- **Umsetzung (Nutzerentscheidung):** Die anschließende Implementierung erfolgt über Subagents mit Claude Opus / Sonnet.

---

## 4. Approaches (betrachtet und entschieden)

Im Rahmen der Konzeption wurden drei Umsetzungswege verglichen (früh verworfen: **Electron** wegen ~300 MB RAM-/Chromium-GPU-Last auf dem Mac mini 2018 neben NDI/ffmpeg; **Tauri** wegen Rust als dritter Toolchain):

| Ansatz | Kurzbeschreibung | Trade-offs | Entscheidung |
|---|---|---|---|
| **1. Native SwiftUI-App (`mac-app/` → `Videowand.app`) + `--cli`-Modus** | Eigenes SwiftPM-Paket in Swift/SwiftUI, idiomatisch im dunklen Studio-Look an die Webapp angelehnt; identische Core-Engine für GUI und `--cli`. | Webapp-Optik wird nativ angenähert statt CSS-Code zu teilen. Dafür kein Henne-Ei-Problem vor Node/pnpm-Install, ~25 MB RAM, 0 % Idle-CPU, native Menubar (`NSStatusItem` + `.accessory`), direkt per `swift test` testbar. | **Gewählt (Nutzerentscheidung)** |
| **2. Swift-Shell (`WKWebView`) + React/Tailwind-UI** | Swift-Host mit Menubar-Bridge und `apps/web`-ähnlicher Web-Oberfläche. | Teilt CSS/Iconoir 1:1 mit `apps/web`, erzeugt aber Henne-Ei-Problem beim Erststart (Node/pnpm vor UI oder eingecheckte JS-Bundles), ~80 MB WebKit-Prozess und Swift↔JS-Bridge-Komplexität. | Verworfen |
| **3. Poliertes CLI-Skript + kleine Swift-Menubar-App** | Erweitertes `install-mac.sh` für die Installation im Terminal + schlanke Menubar-App nur für den Alltag. | Kleinster Aufwand und rein SSH-orientiert, aber Installation bleibt im Terminal ohne UI-Schrittliste, Formular-Wizard und In-App-Log-Umschaltung. | Verworfen |

---

## 5. Architektur & Komponenten

### 5.1 Projektstruktur

Um weder `player/Package.swift` (mit seinen `CNDI`-/`unsafeFlags`-Sonderregeln) noch `pnpm-workspace.yaml` (`packages/*`, `apps/*`) zu belasten, erhält die Mac-App ein eigenes SwiftPM-Paket im Verzeichnis `mac-app/` (Call):

```text
mac-app/
  Package.swift                     # swift-tools-version: 5.9, macOS(.v14)
  Sources/
    WallControlCore/                # Reine, UI-freie Core-Bibliothek (testbar via swift test)
    VideowandApp/                   # SwiftUI-App + AppKit Menubar-Bridge + --cli Entrypoint
  Tests/
    WallControlCoreTests/           # Unit-Tests für Core-Logik & Parser
deploy/mac/
  bootstrap.sh                      # Optionaler 1-Zeilen-Starter für einen nackten Mac
  build-control-app.sh              # Baut Videowand.app nach ~/Applications/Videowand.app
  install-mac.sh                    # CLI-/SSH-All-in-One-Installer
  install-player.sh                 # Einzel-Installer wall-player (nutzt __BIN_DIR__)
  install-worker.sh                 # Einzel-Installer wall-worker (nutzt __BIN_DIR__)
  de.hochschule.wall-player.plist   # LaunchAgent-Template (__BIN_DIR__, __HOME__)
  de.hochschule.wall-worker.plist   # LaunchAgent-Template (__BIN_DIR__, __HOME__)
Install Videowand.command           # Doppelklickbarer Starter im Repo-Root
```

### 5.2 `WallControlCore` (Library)

Alle geschäftskritischen und schwer zu debuggenden Teile liegen entkoppelt von SwiftUI in `WallControlCore`, sodass sie ohne GUI über `swift test` prüfbar sind:

1. **`ProcessRunner` (Protokoll + Live-Implementierung):**
   - Kapselt `Foundation.Process` asynchron mit getrennten `stdout`/`stderr`-Pipes, Live-Zeilen-Callback, `PATH`-Injection, Timeout- und `CancellationError`-Abbruchunterstützung (sauberes `SIGTERM` → Nachfrist → `SIGKILL` für Kindprozesse).
   - Ermöglicht deterministische Unit-Tests ohne echte Systemeingriffe.
2. **`PrerequisiteChecker`:**
   - Prüft geordnet und mit konkreten Versionen/Pfaden:
     - macOS >= 14.0 und Architektur (`arm64` / `x86_64`)
     - Xcode Command Line Tools (`xcode-select -p`)
     - Homebrew (`brew --version`, Suche unter `/opt/homebrew/bin/brew` und `/usr/local/bin/brew`)
     - Node.js (`node -v`, Mindestanforderung Major >= 20)
     - `pnpm` (`pnpm -v`)
     - `ffmpeg` & `ffprobe` (`ffmpeg -version`, `ffprobe -version`)
     - NDI SDK for Apple (`$NDI_SDK_DIR/include/Processing.NDI.Lib.h` oder `/Library/NDI SDK for Apple/include/Processing.NDI.Lib.h`)
     - Optionaler Kiosk-Check: `pmset -g` (Sleep/DisplaySleep/DiskSleep-Werte, rein informativ als Warnung/Empfehlung, blockiert Installation nie)
3. **`InstallerPipeline`:**
   - State-Machine über 7 feste, benannte Installations-/Update-Schritte (siehe Abschnitt 6).
   - Jeder Schritt liefert: `id`, `title`, `description`, `state` (`pending`, `running`, `succeeded`, `warning`, `failed`, `skipped`), `startedAt`, `endedAt`, `summaryLines` (für Kompakt-Log) und optional `actionableError` (`title`, `reason`, `suggestedFix`, `canRetryStep`).
   - Unterstützt vollständigen Durchlauf, **Fortsetzen / Wiederholen ab einem fehlgeschlagenen Schritt** (wichtig bei langen `swift build`- oder `pnpm install`-Läufen) sowie sauberen Abbruch.
4. **`SecretRedactor`, `LogEngine` & `ErrorClassifier`:**
   - **`SecretRedactor`:** Entfernt deterministisch vor jeder Anzeige, Zwischenablage-Kopie und Log-Persistierung:
     - bekannte Token-Werte (z. B. aktiven und eingegebenen `WALL_DEVICE_TOKEN`),
     - `Authorization: Bearer <token>`,
     - `--device-token <token>` bzw. `--device-token=<token>`,
     - `WALL_DEVICE_TOKEN=<token>` (Ersetzung durch `***REDACTED***`).
   - **`LogEngine`:** Führt getrennte Ring- bzw. Stream-Puffer für Kompakt-Ereignisse und vollständige Roh-Zeilen (mit Zeitstempel, Quelle `[Step N / Player / Worker / System]`, Stream `stdout`/`stderr`, Level), persistiert den vollständigen (redigierten) Installationslauf atomar/fortlaufend nach `~/Library/Logs/wall-installer.log` (mit einfacher Größen-/Lauf-Rotation, z. B. letzte 5 Läufe bzw. max. 5 MB).
   - **`ErrorClassifier`:** Übersetzt typische Fehlerbilder in verständliche deutsche Hinweise mit nächstem Schritt (z. B. fehlendes Homebrew, Node < 20 vor neuerem Node im PATH, `pnpm install`-Netzwerkfehler, `sharp`-Native-Module-Fehler auf Intel/ARM, fehlendes NDI SDK, `swift build`-Compiler-Fehler, `launchctl bootstrap`-Berechtigungsfehler, HTTP 401/TLS/DNS beim Servertest).
5. **`ServiceManager` & Config-Store:**
   - Verwaltet `de.hochschule.wall-player` und `de.hochschule.wall-worker` über `launchctl` in `gui/<uid>`: Status lesen (`launchctl print`), laden/entladen (`bootout`/`bootstrap`/`enable`), sofort neu starten (`kickstart -k`), stoppen (`bootout`).
   - Rendert Plists aus den Templates in `deploy/mac/`, ersetzt `__HOME__` und `__BIN_DIR__`, validiert per `plutil -lint`.
   - Liest und schreibt atomar (Temp-Datei + `rename`):
     - `~/Library/Application Support/wall-worker/worker.env` mit zwingendem `chmod 600` (erhält kommentierte oder zusätzliche optionale Keys wie `WALL_ENCODER`, `WALL_STORY_RENDER_MODE`, `WALL_RENDER_WINDOW_*`, `WALL_USE_TASKPOLICY`),
     - `~/Library/Application Support/wall-player/config.json` (Dekodierung/Validierung passend zu `PlayerConfig`: `mediaDir`, `senderNames`, `rotations`, `fps`, `fallbackFile`, `fallbackImage`, `statsIntervalSeconds`),
     - `~/Library/Application Support/videowand/control-settings.json` (`repoPath`, `closeWindowMovesToMenuBar`, `launchAtLoginInMenuBar`).
   - Verwaltet optional den User-LaunchAgent `de.hochschule.wall-control.plist` für `~/Applications/Videowand.app/Contents/MacOS/VideowandApp --menubar` (Call: User-LaunchAgent statt `SMAppService`, da `SMAppService` bei lokal gebauten ad-hoc-signierten Bundles unter macOS 14 unzuverlässig sein kann).
6. **`RuntimeStatusMonitor`:**
   - Ressourcenschonendes Polling: **alle 5 s**, solange Hauptfenster oder Menubar-Popover sichtbar sind; **alle 25 s** im reinen Menubar-Hintergrundmodus (nur Ampel-Status) – ohne unnötige Disk-/Image-Decodierung (Call).
   - Liest ausschließlich lokal und deterministisch (ohne periodisches Server-Polling durch die UI-App und ohne fragiles Freitext-Scraping des Worker-Logs):
     - `launchctl print` für `de.hochschule.wall-player` und `de.hochschule.wall-worker` (läuft / gestoppt / Crash-Loop / Exit-Code / PID),
     - `<mediaDir>/.player-status.json` (`updatedAt` auf Frische <= 30 s prüfen, `sinkKind` `"ndi" | "null"` – mit Fallback auf den letzten Starteintrag in `wall-player.log`, falls noch ein älteres Binary läuft –, `currentFile`, `positionSeconds`, `ndiActive`, `calibrationActive`, `sent`, `repeated`, `skippedFiles`, `blackFrames`),
     - `<mediaDir>/.worker-status.json` (`updatedAt` auf Frische <= 30 s prüfen, `serverReachable`, `lastHeartbeatOkAt`, `lastServerError`, `activeJob`, `lastCompletedJob`),
     - `<mediaDir>/.player-preview.jpg` (nur neu laden, wenn sich Datei-`mtime` geändert hat und Fenster/Popover offen ist),
     - `playlist.json` (Anzahl geladener Einträge, `revision`) + Disk-Freiplatz unter `mediaDir`,
     - inkrementelles Log-Tailing (Byte-Offset-basiert, kein Neulesen ganzer Dateien) von `~/Library/Logs/wall-player.log` und `~/Library/Logs/wall-worker.log` inklusive Parsing der JSON-Statistikzeilen von `wall-player` sowie Warn-/Fehlerzeilen für das Kompakt-Log.
7. **`ServerConnectionTester`:**
   - Führt auf expliziten Nutzerklick („Verbindung testen“) sowie in Schritt 2 der Installation einen `GET <serverUrl>/api/device/playlist`-Request mit `Authorization: Bearer <token>` (Timeout 10 s) aus.
   - Liefert eindeutiges Ergebnis: `Verbunden (HTTP 200, X Playlist-Einträge)`, `Token ungültig (HTTP 401)`, `Unerwarteter Server-Status (HTTP …)`, `TLS-/Zertifikatsfehler` oder `Server nicht erreichbar`.

### 5.3 `VideowandApp` (GUI + Menubar + `--cli`)

- **Ein Executable, drei Startarten (Call):**
  - Normaler App-Start (Doppelklick oder `open ~/Applications/Videowand.app`): startet als reguläre App mit Fenster; ist noch kein Dienst installiert, öffnet direkt die geführte **Installation**, sonst das **Status-Dashboard**.
  - `--menubar`: startet direkt ohne Fenster in `.accessory`-Policy als Menubar-Ampel (genutzt beim Login-Autostart).
  - `--cli`: führt exakt dieselbe `PrerequisiteChecker`- und `InstallerPipeline`-Engine von `WallControlCore` im Terminal aus (ohne AppKit-Fenster), ideal für SSH-Sessions oder automatisierte Skripte.
  - `--repo <pfad>`: übergibt oder aktualisiert den bekannten Repo-Pfad (wird in `control-settings.json` gespeichert, sodass auch spätere Aufrufe über Launchpad/Spotlight/Autostart Updates aus dem richtigen Repo bauen können).

- **`--cli`-Vertrag für Flags, Interaktion & Exit-Codes (Call):**
  - Unterstützte Flags: `--server-url <URL>`, `--device-token <TOKEN>` (alternativ Env `WALL_SERVER_URL`, `WALL_DEVICE_TOKEN`), `--media-dir <PFAD>`, `--bin-dir <PFAD>`, `--skip-connection-test`, `--require-ndi`, `--non-interactive`, `--verbose`.
  - *Konfiguration (Schritt 2):* Sind URL oder Token weder per Flag/Env noch bereits gültig in `worker.env` vorhanden, fragt `--cli` bei aktivem TTY kurz interaktiv nach (Token ohne Echo). Mit `--non-interactive` oder ohne TTY bricht es nicht hart ab, sondern fährt ohne Rückfrage fort und belässt den Worker im unkonfigurierten Zustand (wie bisher).
  - *Fehlendes Homebrew:* `--cli` gibt den offiziellen Homebrew-Installationsbefehl aus und beendet sich deterministisch mit **Exit-Code `2`** (manuelle Voraussetzung fehlt), weil Homebrew interaktives `sudo` verlangen kann.
  - *Fehlendes NDI SDK:* gibt eine klare Warnung aus und fährt im `NullSink`-Modus fort (**Exit-Code `0`**), außer `--require-ndi` ist gesetzt (dann **Exit-Code `2`**).
  - *Ausgabe:* `stdout` zeigt kompakte Schritt-Ausgabe; das vollständige, Token-redigierte Detail-Log landet immer in `~/Library/Logs/wall-installer.log` (`--verbose` spiegelt das Detail-Log zusätzlich nach `stdout`).

### 5.4 Starter & Shell-Skripte (`deploy/mac/` und Repo-Root)

- **`Install Videowand.command` (Repo-Root, ausführbar, Doppelklick im Finder; Call):**
  1. Bestimmt `REPO` aus dem eigenen Verzeichnis.
  2. Prüft `xcode-select -p`. Fehlen die Command Line Tools, öffnet es `xcode-select --install`, erklärt im kleinen Terminal-Fenster in 3 Zeilen, was zu klicken ist, und wartet/beendet sauber mit Hinweis auf erneuten Doppelklick nach Abschluss.
  3. Prüft, ob `~/Applications/Videowand.app` fehlt oder veraltet ist (z. B. neuere Quellen in `mac-app/` oder `.built-commit`-Marker geändert) und baut bei Bedarf via `deploy/mac/build-control-app.sh`.
  4. Startet `open "$HOME/Applications/Videowand.app" --args --repo "$REPO"` und schließt den Launcher sauber.
- **`deploy/mac/bootstrap.sh` (optionaler 1-Zeilen-Einstieg; Call):**
  - Für einen komplett leeren Mac mini (mit `curl ... | bash` oder lokal ausgeführt): prüft `xcode-select -p` und `git`, klont bzw. aktualisiert das Repo nach `~/Videowand` (überschreibbar via `VIDEOWAND_DIR` / `--dir`) und startet anschließend `build-control-app.sh` + `Videowand.app`.
- **`deploy/mac/build-control-app.sh`:**
  - Baut `mac-app` mit `swift build -c release --package-path "$REPO/mac-app"`.
  - Baut in ein Staging-Bundle `~/Applications/Videowand.app.new/Contents/{MacOS,Resources}`, schreibt `Info.plist` (Bundle-ID `de.hochschule.wall-control`, `LSMinimumSystemVersion` `14.0`, `NSHighResolutionCapable`), erzeugt ein minimalistisches dunkles App-Icon (`AppIcon.icns`), speichert den gebauten Commit-/Quell-Hash als `.built-commit`-Marker, führt `codesign --force --sign -` (ad-hoc) durch und tauscht anschließend atomar aus (`Videowand.app` → `.old` → `.new` → `Videowand.app`, `.old` entfernen).
- **`deploy/mac/install-mac.sh` (Single-Source-Wrapper; Call):**
  - Wird zum dünnen Wrapper ohne doppelte Installationslogik: baut bei Bedarf `mac-app` (`swift build -c release` bzw. `build-control-app.sh`) und delegiert die 7-Schritt-Pipeline direkt an `VideowandApp --cli "$@"`.
- **`deploy/mac/install-player.sh`, `install-worker.sh`, `*.plist` (Entwickler-Einzelskripte; Call):**
  - Bleiben als schlanke Einzelkomponenten-Skripte für Entwickler erhalten (z. B. isoliertes Bauen/Restart von nur Player oder nur Worker), duplizieren aber nicht die 7-Schritt-Pipeline.
  - Plist-Templates erhalten Platzhalter `__BIN_DIR__` und `__HOME__`; `BIN_DIR` standardmäßig `~/Library/Application Support/videowand/bin` (ohne `sudo`, optional über `--bin-dir` überschreibbar).

### 5.5 Additive lokale Status-Telemetrie in `wall-player` und `wall-worker` (Call)

Um im Dashboard, im Menubar-Popover und im Kompakt-Log verlässliche Daten ohne fragiles Freitext-Log-Scraping und ohne Server-Polling der Kontroll-App zu liefern, werden zwei minimale, vollständig abwärtskompatible Status-Felder/-Dateien ergänzt:
1. **`wall-worker` (`apps/worker`):** Schreibt bei jedem Heartbeat-, Job-Start-, Job-Ende- oder Server-Fehler-Ereignis atomar (`*.tmp` → `rename`) `<mediaDir>/.worker-status.json`:
   - `updatedAt` (ISO-8601),
   - `serverReachable` (`boolean`), `lastHeartbeatOkAt` (ISO-8601 | `null`), `lastServerError` (`string | null`),
   - `activeJob` (`{ id, jobType, startedAt } | null`),
   - `lastCompletedJob` (`{ id, jobType, finishedAt, ok } | null`).
2. **`wall-player` ([main.swift](../../../player/Sources/wall-player/main.swift)):** Ergänzt im bestehenden `<mediaDir>/.player-status.json` das Feld `"sinkKind": "ndi" | "null"` (via `#if WALL_PLAYER_NDI`). `RuntimeStatusMonitor` unterscheidet damit eindeutig zwischen `NDI aktiv` (grün), `NullSink / ohne NDI SDK` (gelb) und `NDI inaktiv / Status veraltet` (rot/gelb); fehlt das Feld bei einem älteren Binary, greift ein Fallback auf die letzte Startzeile in `wall-player.log`.

---

## 6. Installations- und Update-Ablauf (7 sichtbare Schritte)

Sowohl im GUI-Installer als auch im `--cli`-Modus läuft exakt dieselbe 7-schrittige Pipeline ab. Die Schrittliste ist von Beginn an vollständig sichtbar, sodass jederzeit klar ist, **was gerade passiert** und **welche Schritte noch anstehen**:

1. **System & Voraussetzungen prüfen / einrichten**
   - Prüft macOS >= 14, CPU-Architektur, Xcode CLT, Homebrew, Node >= 20, `pnpm`, `ffmpeg`/`ffprobe`, `NDI SDK for Apple`.
   - *Fehlt Homebrew:* Zeigt geführte Karte mit 1-Klick-Befehl („Im Terminal öffnen / Befehl kopieren“ für das offizielle Homebrew-Skript, weil Homebrew interaktives `sudo` benötigen kann) und Button **„Erneut prüfen“**.
   - *Fehlen `node` (< 20), `pnpm` oder `ffmpeg`:* Installiert automatisch per `brew install` (bzw. `brew upgrade node` / `corepack enable`), gestreamt ins Log.
   - *Fehlt NDI SDK:* Markiert Hinweis/Warnung mit Link (`https://ndi.video`), dass der Player zunächst im stummen `NullSink`-Testmodus baut; Button **„Erneut prüfen“** erlaubt direktes Weiterbauen, sobald das SDK installiert ist, oder bewusstes Fortfahren ohne NDI.
2. **Server-Verbindung & Geräte-Konfiguration**
   - Liest ggf. vorhandene Werte aus `worker.env` und `config.json`.
   - Eingabefelder: `WALL_SERVER_URL`, `WALL_DEVICE_TOKEN` (maskiertes `SecureField` + Einblend-Schalter), `WALL_MEDIA_DIR` (Default `~/WallMedia`), optional Encoder (`h264_videotoolbox` Standard / `libx264`) und Monitor-Drehungen (`cw`/`ccw` je Monitor).
   - Bei Update-Läufen mit gültig vorkonfiguriertem `worker.env` vorbefüllt + direkter **„Verbindung testen“**-Check gegen `/api/device/playlist` (optional überspringbar bei Offline-Test, klar gekennzeichnet).
   - Schreibt `worker.env` (`chmod 600`) und `config.json` (nur falls nicht vorhanden oder im Formular geändert).
3. **Abhängigkeiten installieren (`pnpm install`)**
   - Option im Update-Modus: optionales `git pull --ff-only` vorab (nur wenn Arbeitsverzeichnis sauber und gewünscht).
   - Führt `pnpm --dir <repo> install --frozen-lockfile` aus (übersprungen/schnell bei bereits aktuellem `node_modules`, im Update-Modus auf Wunsch erzwungen).
4. **`wall-worker` bauen & bereitstellen**
   - Baut `@videowand/shared` und `@videowand/worker`.
   - Erstellt Produktions-Bundle in `~/Library/Application Support/wall-worker/app` (`pnpm deploy --prod --legacy` über Staging-Ordner `app.new`).
   - Prüft `sharp`-Native-Modul und führt bei Bedarf automatisch `pnpm rebuild sharp` aus.
   - Schreibt Launcher-Skript nach `~/Library/Application Support/videowand/bin/wall-worker`.
5. **`wall-player` bauen & installieren**
   - Führt `swift build -c release --package-path <repo>/player` aus (mit Erkennung von `NDI_SDK_DIR` bzw. `/Library/NDI SDK for Apple`).
   - Installiert Binary nach `~/Library/Application Support/videowand/bin/wall-player`.
   - Erzeugt bei Erstinstallation initial `~/WallMedia/playlist.json` (`{"items":[],"playNow":null,"revision":0}`), falls nicht vorhanden.
6. **Hintergrunddienste & Kontroll-App einrichten**
   - Erzeugt `de.hochschule.wall-player.plist` und `de.hochschule.wall-worker.plist` in `~/Library/LaunchAgents/`, prüft mit `plutil -lint`, lädt/startet `wall-player` sauber mit `launchctl bootout` + `bootstrap` + `enable`.
   - *Startregel für `wall-worker` (Call):*
     - **Unvollständige Config / Platzhalter** (`WALL_SERVER_URL` oder `WALL_DEVICE_TOKEN` leer oder Platzhalter `https://wall.example.org` / `change-me*`): Plist wird installiert, `de.hochschule.wall-worker` aber **nicht** gestartet (identisch zum bisherigen `install-worker.sh`); Schritt 6 endet mit Status **Warnung** (gelb, kein Fehler) und Hinweis auf fehlende Server-Daten.
     - **Gültige Config, auch bei in Schritt 2 übersprungenem („Offline-Test“) oder transient fehlgeschlagenem Server-Test:** `de.hochschule.wall-worker` wird trotzdem geladen und gestartet, sodass er sich selbstständig verbindet, sobald Netz/Server erreichbar sind.
   - *Alte `/usr/local/bin/wall-*`-Dateien:* sofern ohne `sudo` löschbar, automatisch entfernen; sonst Hinweis mit kopierbarem `sudo rm -f ...`.
   - *Selbst-Update von `Videowand.app` (Call):* Prüft `.built-commit` gegen den aktuellen Repo-/Quellenstand. Ist die App bereits aktuell (z. B. frisch über `Install Videowand.command` gebaut), wird der Rebuild übersprungen. Nach einem Repo-Update baut `build-control-app.sh` nach `Videowand.app.new` und tauscht atomar aus; die laufende App beendet Schritt 7 normal zu Ende und zeigt erst danach ein Banner **„Kontroll-App aktualisiert – jetzt neu starten“** (detached `sleep 0.5; open ~/Applications/Videowand.app` + sauberes Beenden). Richtet auf Wunsch (Toggle) den Menubar-Autostart `de.hochschule.wall-control.plist` ein.
7. **Funktionsprüfung & Mac-Check**
   - Prüft innerhalb eines kurzen Fensters (~10 s), ob `wall-player` und (bei gültiger Config) `wall-worker` laufen, `wall-player` `.player-status.json` aktualisiert und welchen `sinkKind` (`ndi` → grün vs. `null` → gelb/Warnung) er meldet.
   - *Bewertung von `wall-worker` in Schritt 7 (Call):* Bei unvollständiger Config oder laufendem Worker ohne Server-Erreichbarkeit (`.worker-status.json`: `serverReachable == false`) endet Schritt 7 mit Status **Warnung** (gelb). Nur ein abgestürzter oder nicht startender LaunchAgent zählt als **Fehler** (rot).
   - Zeigt optionalen, nicht-blockierenden **Kiosk-Check** für Produktiv-Mac-minis:
     - Aktueller `pmset`-Ruhezustand-Status (mit kopierbarem Befehl `sudo pmset -a sleep 0 displaysleep 0 disksleep 0`, falls Sleep noch aktiviert ist),
     - Erinnerung an **Automatische Anmeldung** und **Bildschirmschoner aus** (Systemeinstellungen).

**Fehler- & Update-Verhalten:** Scheitert ein Schritt (z. B. Schritt 5 wegen fehlender Xcode-Komponente), bleiben bereits abgeschlossene Schritte grün; der Nutzer sieht direkt die Fehlerkarte mit Lösungshinweis und kann per **„Ab diesem Schritt fortsetzen“** oder **„Schritt wiederholen“** weiterlaufen lassen, ohne alles von vorn zu beginnen.

---

## 7. 2-Stufen-Logging (Installation & laufender Betrieb)

Das 2-Stufen-Log gilt durchgängig sowohl während der Installation als auch im Betriebs-Tab **Logs**:

### Stufe 1: Kompakt-Log (Standard)
- **Im Installer:** Zeigt pro Schritt nur das Wesentliche (Start, entscheidende Zwischenergebnisse wie `Node v22.14 gefunden`, `NDI SDK erkannt`, `wall-player gebaut in 38 s`, `LaunchAgents gestartet`).
- **Im Betrieb (`Player` / `Worker`):** Filtert periodisches Rauschen (wie die 10-sekündlichen JSON-Stats-Zeilen von `wall-player`) und zeigt stattdessen verständliche Ereignisse: Player-Wechsel/`sinkKind` aus `.player-status.json`, Worker-Job- und Server-Zustandswechsel primär aus `.worker-status.json` sowie ergänzende Warn- und Fehlerzeilen aus `wall-player.log` und `wall-worker.log` (z. B. `Wiedergabe gewechselt: beitrag_42.mp4`, `NDI aktiv (WALL-1..3)`, `Render-Job gestartet/fertig`, `Warnungen`, `Fehler`).
- **Bei Fehlern:** Zeigt eine hervorgehobene Fehlerkarte:
  - Klartext-Titel (`z. B. Server lehnt Device-Token ab (HTTP 401)`),
  - die 3–5 wichtigsten relevanten Logzeilen,
  - konkrete Handlungsempfehlung + Direkt-Button (`Detail-Log öffnen`, `Konfiguration prüfen`, `Erneut versuchen`).

### Stufe 2: Detail-Log (per Schalter „Detail-Log einblenden“)
- Umschaltbar jederzeit – auch **während** einer laufenden Installation, ohne den Lauf zu unterbrechen.
- Zeigt den vollständigen, ungefilterten Roh-Stream (mit Zeitstempel, Quelle `[Installer | Player | Worker]`, Stream `stdout`/`stderr`) in Monospace-Darstellung (`NSFont.monospacedSystemFont`).
- Enthält Such-/Filterfeld, Quellen-Filter (`Alle`, `Installer`, `Player`, `Worker`), Auto-Scroll-Toggle (pausiert automatisch, wenn nach oben gescrollt wird) und Begrenzung im Speicher auf die letzten z. B. 5.000 Zeilen, damit die App auch nach Tagen Dauerbetrieb schlank bleibt.
- **Aktionen im Detail-Log:**
  - **„Diagnose kopieren“:** Kopiert Systeminfos (macOS-Version, Architektur, NDI-SDK-Status, Service-Zustände, App-Version) + aktuelles Detail-Log **zwingend Token-redigiert** in die Zwischenablage.
  - **„Im Finder öffnen“:** Öffnet direkt `~/Library/Logs/wall-installer.log`, `wall-player.log` oder `wall-worker.log`.

### Sicherheit & Persistenz
- Jeder Logeintrag durchläuft `SecretRedactor`, bevor er ins UI-Modell, in `wall-installer.log` oder in die Zwischenablage gelangt.
- `wall-installer.log` protokolliert jeden Installations- und Update-Lauf vollständig (inkl. Kommandozeilen mit redigierten Tokens, Dauer und Exit-Codes), damit Probleme auch nach App-Neustart nachvollziehbar bleiben.

---

## 8. UI-Aufbau & Fenster ↔ Menubar-Modus

### 8.1 Gestaltungsprinzipien (idiomatisches dunkles SwiftUI)
- Einheitlich dunkles Erscheinungsbild (`.preferredColorScheme(.dark)`), ruhiger Studio-Kontrast in Anlehnung an die Webapp:
  - dunkler Basishintergrund (`Color.black` / `windowBackgroundColor` im Dark Mode), abgesetzte Kartenflächen mit feinen 1-pt-Konturen (`Color.white.opacity(0.08–0.12)`),
  - klare Typografie (SF Pro für UI, SF Mono für Pfade/Zähler/Logs, `monospacedDigit()` für laufende Timer/Frame-Zähler),
  - sparsame Semantik-Farben nur für Status (Grün = läuft/OK, Amber = Warnung/`NullSink`/Update, Rot = Fehler/gestoppt).
- Bewusst **keine** Kopie von Web-Layout-Hacks: native macOS-Toolbar, Split-/Tab-Navigation, `Form`/`LabeledContent` für Einstellungen und natives `NSStatusItem` + `NSPopover`.

### 8.2 Hauptfenster (Installation & Kontrollzentrum)

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│  ● Videowand Mac-Kontrolle      [● NDI aktiv] [● Worker online] [In Menubar] │
├──────────────────┬───────────────────────────────────────────────────────────┤
│  Navigation      │                                                           │
│                  │  (Bei Erststart / Update-Klick → Installations-Ansicht)   │
│  [1] Status      │                                                           │
│  [2] Installation│  ┌─ Installationsschritte (3 von 7 erledigt) ───────────┐ │
│  [3] Logs        │  │ ✓ 1. Voraussetzungen prüfen              (1.2 s)     │ │
│  [4] Einstellungen  │ ✓ 2. Server-Konfiguration & Test         (0.8 s)     │ │
│                  │  │ ✓ 3. Workspace-Abhängigkeiten (pnpm)     (14.5 s)    │ │
│                  │  │ ◐ 4. wall-worker bauen & deployen ...   (läuft 9 s) │ │
│                  │  │ ○ 5. wall-player bauen (Swift)           (ausstehend)│ │
│                  │  │ ○ 6. Hintergrunddienste einrichten       (ausstehend)│ │
│                  │  │ ○ 7. Funktionsprüfung & Mac-Check        (ausstehend)│ │
│                  │  └──────────────────────────────────────────────────────┘ │
│                  │                                                           │
│                  │  ┌─ Log ───────────── [Kompakt | Detail] [Diagnose kop.]┐ │
│                  │  │ 13:42:08  @videowand/shared gebaut                   │ │
│                  │  │ 13:42:12  @videowand/worker wird gebündelt ...       │ │
│                  │  │ (Bei Fehler: Fehlerkarte + Ursache + Lösung + Retry) │ │
│                  │  └──────────────────────────────────────────────────────┘ │
├──────────────────┴───────────────────────────────────────────────────────────┤
│  Status-Ansicht (im Alltag):                                                 │
│  ┌─ Player (de.hochschule.wall-player) ─┐ ┌─ Live-Vorschau (.player-preview)┐│
│  │ ● Läuft · NDI: WALL-1..3 aktiv       │ │  ┌──────────────────────────┐  ││
│  │ Datei: beitrag_08.mp4 · 00:14        │ │  │   [ 3-Monitor-Vorschau ] │  ││
│  │ Frames: 18.420 · Drops/Black: 0 / 0  │ │  └──────────────────────────┘  ││
│  │ [Neustart] [Stoppen]                 │ │  Playlist: 6 Einträge · Rev 14 ││
│  └──────────────────────────────────────┘ └────────────────────────────────┘│
│  ┌─ Worker (de.hochschule.wall-worker) ─┐ ┌─ Mac & Speicher ───────────────┐│
│  │ ● Läuft · Server: OK                 │ │  ~/WallMedia: 4,2 GB / 210 GB  ││
│  │ Encoder: h264_videotoolbox           │ │  Kiosk: Sleep aus ✓ / Warnung  ││
│  │ [Neustart] [Stoppen] [Server testen] │ │  [Update / Neu installieren]    ││
│  └──────────────────────────────────────┘ └────────────────────────────────┘│
└──────────────────────────────────────────────────────────────────────────────┘
```

*(Hinweis zur Übersichtlichkeit in der App: Im laufenden Betrieb zeigen sich Status, Installation/Update, Logs und Einstellungen jeweils als eigene saubere Inhaltsansicht über die linke Seitenleiste.)*

### 8.3 Fenster ↔ Menubar-Wechsel

- **Fenster-Modus (Standard beim interaktiven Öffnen):** `NSApp.setActivationPolicy(.regular)` – App erscheint regulär im Dock, Cmd+Tab und mit normalem Fenster. Das `NSStatusItem` in der Menubar ist bereits aktiv (oder wird konsistent angezeigt), sodass Status jederzeit auch oben rechts ablesbar ist.
- **In die Menubar wandern:**
  - Auslöser 1: Klick auf den Button **„In Menubar“** in der Fenster-Toolbar (oder Shortcut `Cmd+M` / Menüeintrag).
  - Auslöser 2: Schließen des Hauptfensters (`×`), sofern die Einstellung **„Beim Fensterschließen in Menubar bleiben“** aktiv ist (Standard: **an**, Call; abschaltbar unter Einstellungen).
  - Wirkung: Hauptfenster wird geschlossen, `NSApp.setActivationPolicy(.accessory)` blendet Dock-Icon und Menüleisten-App-Menü aus; nur das `NSStatusItem` bleibt in der macOS-Menubar.
- **Menubar-Icon (Ampel-Status):**
  - **Grün (gefüllt/aktiv):** `wall-player` und `wall-worker` laufen; NDI aktiv (oder Player gesund).
  - **Gelb (Warnung):** Einer der Dienste gestoppt, `NullSink` (kein NDI SDK), Player-Status veraltet (> 30 s) oder aktive Installation läuft.
  - **Rot (Fehler):** Dienst abgestürzt / Crash-Loop oder letzter Installations-/Verbindungsfehler.
  - **Icon-Stil (Call):** Monochrome macOS-Template-Kontur (3 stilisierte Hochformat-Balken für die 3-Monitor-Wand) plus kleines farbiges Status-Badge, damit das Icon im hellen wie dunklen macOS-Menubar-Stil sauber lesbar bleibt.

```text
┌─ Menubar-Popover ──────────────────────┐
│ ● Videowand läuft           [NDI aktiv]│
│ ────────────────────────────────────── │
│ Player: ● Läuft · beitrag_08.mp4       │
│ Worker: ● Läuft · Server OK            │
│                                        │
│ [ Player neu starten ]                 │
│ [ Worker neu starten ]                 │
│ [ Logs ansehen ]                       │
│ ────────────────────────────────────── │
│ [ Kontroll-Fenster öffnen ]            │
│ [ Kontroll-App beenden ]               │
│   (Player & Worker laufen weiter)      │
└────────────────────────────────────────┘
```

- **Zurück ins Fenster:** Klick auf **„Kontroll-Fenster öffnen“** im Popover setzt `NSApp.setActivationPolicy(.regular)`, bringt die App in den Vordergrund (`NSApp.activate(ignoringOtherApps: true)`) und öffnet/fokussiert das Hauptfenster.
- **Beenden vs. Dienste:** **„Kontroll-App beenden“** schließt ausschließlich `Videowand.app` mit explizitem Hinweis, dass `wall-player` und `wall-worker` als LaunchAgents weiterlaufen.
- **Autostart beim Mac-Login (optional, Call: im Standard empfohlen):** Schalter in den Einstellungen (und als Checkbox im letzten Installationsschritt) richtet `de.hochschule.wall-control.plist` mit `--menubar` ein, sodass nach Mac-Neustart und Auto-Login sofort die Menubar-Ampel bereitsteht.

---

## 9. Offen für den Builder (What's left to the builder)

Folgende Detailentscheidungen bleiben bewusst dem Implementierungsplan bzw. den Builder-Subagents überlassen:
- Exakte interne Dateiaufteilung und Symbolbenennung innerhalb `mac-app/Sources/WallControlCore/` und `mac-app/Sources/VideowandApp/`.
- Feinschliff von SwiftUI-Views, Abständen, SF-Symbol-Auswahl, `@Observable`-State-Kapselung und Tastenkürzeln.
- Konkrete Regex-/Musterregeln im `ErrorClassifier` und im JSON-Statistik-Parser für `wall-player.log`, solange alle in Abschnitt 5.2/7 beschriebenen Fehlerklassen, Status-Events und die Token-Redaktion durch Unit-Tests in `WallControlCoreTests` abgedeckt sind.
- Erzeugung des minimalistischen `.icns`-App-Icons in `deploy/mac/build-control-app.sh` (z. B. via kleinem Swift-/CoreGraphics-Renderer oder `iconutil`).
- Exakte Implementierung des Byte-Offset-Log-Tailers und Debounce-/Timer-Intervalle im `RuntimeStatusMonitor` (unter Einhaltung der 5 s / 25 s-Ressourcengrenzen).
