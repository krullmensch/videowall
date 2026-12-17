# Mac-Installer & Kontroll-App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Native macOS-App (`Videowand.app` + `--cli`) im idiomatischen dunklen SwiftUI-Stil als geführter 7-Schritt-All-in-One-Installer, 2-Stufen-Log-Viewer und Fenster-↔-Menubar-Kontrollzentrum für `wall-player` und `wall-worker`, ergänzt um zwei minimale additive Status-Telemetrie-Erweiterungen und aktualisierte Starter-Skripte.

**Architecture:** Eigenständiges SwiftPM-Paket `mac-app/` mit UI-freier, unit-testbarer Core-Bibliothek `WallControlCore` (Single Source of Truth für GUI und `--cli`) und Executable `VideowandApp` (SwiftUI + AppKit `NSStatusItem`/`NSPopover` + `--cli`-Entrypoint vor AppKit-Start). `wall-player` und `wall-worker` bleiben eigenständige LaunchAgents im `sudo`-freien User-Pfad `~/Library/Application Support/videowand/bin/` und melden ihren Zustand lokal über `.player-status.json` (inkl. `sinkKind`) sowie `.worker-status.json`.

**Tech Stack:** Swift 5.9+ (`.macOS(.v14)`), SwiftUI, AppKit (`NSStatusItem`, `NSPopover`, `NSWorkspace`), XCTest, TypeScript / Node.js 20+ (`vitest`, `@videowand/worker`), Bash, `launchctl`, `plutil`, `codesign`.

**Spec:** `docs/superpowers/specs/2026-12-17-mac-installer-control-app-design.md`

## Global Constraints

- Zielplattform: Mac mini 2018 (Intel `x86_64`, macOS Sonoma 14.6.1) und Apple Silicon (`arm64`, macOS 14+); `mac-app/Package.swift` mit `swift-tools-version: 5.9` und `platforms: [.macOS(.v14)]`.
- Kindprozess-PATH: `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`.
- Standard-Binärpfad ohne `sudo`: `~/Library/Application Support/videowand/bin/{wall-player,wall-worker}`; `--bin-dir` ist ausschließlich CLI-/Skript-Option.
- Bestehende Konfigurations-/Datenpfade: `~/Library/Application Support/wall-player/config.json`, `~/Library/Application Support/wall-worker/worker.env` (`chmod 600`), `~/Library/Application Support/wall-worker/app/`, `~/WallMedia/` (`playlist.json`, `.player-status.json`, `.player-preview.jpg`, neu `.worker-status.json`).
- App-Bundle & App-Config: `~/Applications/Videowand.app` (Bundle-ID `de.hochschule.wall-control`, ad-hoc `codesign --force --sign -`), `~/Library/Application Support/videowand/control-settings.json`.
- LaunchAgents: `de.hochschule.wall-player`, `de.hochschule.wall-worker`, optional `de.hochschule.wall-control` (mit `--menubar`).
- Logs: `~/Library/Logs/wall-player.log`, `wall-worker.log`, `wall-installer.log` (max. 5 MB / letzte 5 Läufe; UI-Ringpuffer max. 5.000 Rohzeilen).
- Token-Sicherheit: `WALL_DEVICE_TOKEN`, `Authorization: Bearer ...` und `--device-token`-Werte überall durch `***REDACTED***` ersetzen (UI, Detail-Log, Kopier-Diagnose, `wall-installer.log`).
- Ressourcen: Status-Polling alle 5 s bei sichtbarem Fenster/Popover, alle 25 s im Menubar-Hintergrund; `.player-preview.jpg` nur bei geänderter `mtime` und sichtbarem UI laden.
- Keine Änderungen an `PlaybackEngine`, `FrameSlicer`, `NDISink`, `BeitragRenderer`, `StoryRenderer`, `PlaylistSyncManager` (erlaubt sind nur `.worker-status.json` in `apps/worker` und `sinkKind` in `player/Sources/wall-player/main.swift`).
- Idiomatisches dunkles SwiftUI (`.preferredColorScheme(.dark)`), bewusst ohne 1:1-Nachbau der Webapp-CSS-Tokens.

## Review Focus

1. **Token-Leak in Logs, Fehlermeldungen oder Diagnose-Kopie** (Sonderzeichen wie `+`, `/`, `=` im Token, `Bearer`-Header, `--device-token=...`) → muss überall deterministisch zu `***REDACTED***` werden. *Test in Task 2.*
2. **Bestehende `worker.env` mit Kommentaren, Zusatz-Keys (`WALL_ENCODER`, `WALL_RENDER_WINDOW_*`) und `0600`-Rechten** → Bearbeiten von URL/Token darf fremde Keys/Kommentare nicht verlieren und Berechtigungen nie lockern. *Test in Task 3.*
3. **Veraltete (> 30 s), korrupte oder fehlende Statusdateien (`.player-status.json`, `.worker-status.json`) sowie rotierte/trunkierte Logdateien** → kein Absturz, Offset-Reset bei geschrumpfter Logdatei, Zustand wechselt sauber auf Warnung. *Test in Task 5.*
4. **Abbruch oder Fehler mitten in der 7-Schritt-Pipeline & Wiederaufnahme ab fehlgeschlagenem Schritt** → `CancellationError` beendet Kindprozess (`SIGTERM`), erledigte Schritte bleiben grün, `resume(from:)` läuft ab dem gewünschten Schritt weiter. *Test in Task 2 & Task 4.*
5. **Headless-/SSH-Aufruf (`VideowandApp --cli` / `install-mac.sh`) ohne TTY oder ohne Homebrew** → startet niemals AppKit, hängt nicht an Eingaben, liefert deterministisch Exit-Code `2` (Homebrew fehlt oder `--require-ndi` ohne SDK) bzw. `0` mit unkonfiguriertem Worker bei `--non-interactive`. *Test in Task 6.*

---

## Dateistruktur

```text
apps/worker/src/
  workerStatusStore.ts              # Atomares Schreiben von <mediaDir>/.worker-status.json
  workerLoop.ts                     # Ruft statusStore bei Heartbeat & Render-Jobs auf
  index.ts                          # Verdrahtet WorkerStatusStore in main()
apps/worker/test/
  workerStatusStore.test.ts         # Unit-Tests für WorkerStatusStore
  workerLoop.test.ts                # Tests für Status-Updates in WorkerLoop
player/Sources/wall-player/
  main.swift                        # Ergänzt sinkKind ("ndi" | "null") in .player-status.json
player/Tests/
  smoke.sh                          # Prüft zusätzlich sinkKind in .player-status.json
mac-app/
  Package.swift                     # SwiftPM-Paket (swift-tools-version: 5.9, macOS 14+)
  Sources/WallControlCore/
    ControlPaths.swift              # Zentrale Pfad-/Label-Definitionen (konfigurierbar für Tests)
    ProcessRunner.swift             # Protokoll ProcessRunning + LiveProcessRunner (SIGTERM/Cancellation)
    SecretRedactor.swift            # Token-Redaktion für Logs, Zwischenablage und Dateien
    LogEngine.swift                 # 2-Stufen-Log-Modell (Kompakt/Detail), Ringpuffer, wall-installer.log-Rotation
    ErrorClassifier.swift           # Übersetzt Roh-Fehler in Ursache + Lösungshinweis
    ConfigStore.swift               # Lesen/atomares Schreiben worker.env (0600), config.json, control-settings.json
    ServiceManager.swift            # Plist-Rendering, launchctl print/bootout/bootstrap/kickstart, Legacy-/usr/local/bin-Check
    ServerConnectionTester.swift    # GET /api/device/playlist gegen wall-server (10 s Timeout)
    PrerequisiteChecker.swift       # macOS, Arch, CLT, Homebrew, Node >= 20, pnpm, ffmpeg, NDI SDK, pmset
    InstallerPipeline.swift         # 7-Schritt-State-Machine, Resume/Retry, Self-Update-Check
    LogFileTailer.swift             # Byte-Offset-Log-Tailer mit Trunkierungs-Reset + Stats-Parser
    RuntimeStatusMonitor.swift      # Lokales 5s/25s-Polling (.player-status, .worker-status, preview, launchctl)
    CLIArguments.swift              # Argument-Parser für --cli / --menubar / --repo
    CLIRunner.swift                 # Headless-Ausführung von InstallerPipeline inkl. TTY-Prompt & Exit-Codes
  Sources/VideowandApp/
    main.swift                      # Verzweigt vor NSApplication auf --cli / --help
    AppState.swift                  # @Observable App-Zustand für Installer, Status, Logs, Settings & Menubar
    MenuBarController.swift         # NSStatusItem (3-Monitor-Template + Ampel-Badge), NSPopover, Policy-Wechsel
    MenuBarPopoverView.swift        # Kompaktes Menubar-Popover
    MainWindowView.swift            # NavigationSplitView, Toolbar, Neustart-Banner
    StatusDashboardView.swift       # Player-/Worker-/Preview-/Kiosk-Dashboard
    InstallerView.swift             # 7-Schritt-Liste, Prereq-Karten, Config-Formular, Fehlerkarten, 2-Stufen-Log
    LogsView.swift                  # Kompakt/Detail-Umschalter, Filter, Suche, Diagnose-Kopie, Finder
    SettingsView.swift              # Config-Editor + Fenster-/Menubar-/Autostart-Einstellungen
  Tests/WallControlCoreTests/
    SecretRedactorTests.swift
    ProcessRunnerTests.swift
    LogEngineTests.swift
    ErrorClassifierTests.swift
    ConfigStoreTests.swift
    ServiceManagerTests.swift
    ServerConnectionTesterTests.swift
    PrerequisiteCheckerTests.swift
    InstallerPipelineTests.swift
    LogFileTailerTests.swift
    RuntimeStatusMonitorTests.swift
    CLIArgumentsTests.swift
    CLIRunnerTests.swift
deploy/mac/
  de.hochschule.wall-player.plist   # LaunchAgent-Template (__BIN_DIR__, __HOME__)
  de.hochschule.wall-worker.plist   # LaunchAgent-Template (__BIN_DIR__, __HOME__)
  build-control-app.sh              # Release-Build, .icns-Erzeugung, ad-hoc codesign, atomarer Bundle-Tausch
  bootstrap.sh                      # Optionaler 1-Zeilen-Starter für nackten Mac
  install-mac.sh                    # Dünner Wrapper auf VideowandApp --cli "$@"
  install-player.sh                 # Entwickler-Einzelskript (Default BIN_DIR ohne sudo, --bin-dir)
  install-worker.sh                 # Entwickler-Einzelskript (Default BIN_DIR ohne sudo, --bin-dir)
Install Videowand.command           # Doppelklickbarer Starter im Repo-Root
README.md                           # Doku-Abschnitt für Mac-Installer & Kontroll-App aktualisieren
```

---

### Task 1: Additive Status-Telemetrie in `wall-worker` und `wall-player`

**Files:**
- Create: `apps/worker/src/workerStatusStore.ts`
- Modify: `apps/worker/src/workerLoop.ts:17-136`
- Modify: `apps/worker/src/index.ts:1-36`
- Create: `apps/worker/test/workerStatusStore.test.ts`
- Modify: `apps/worker/test/workerLoop.test.ts`
- Modify: `player/Sources/wall-player/main.swift:76-96`
- Modify: `player/Tests/smoke.sh:36-52`

**Interfaces:**
- Consumes: `writeFileAtomic(path: string, data: string): void` (`apps/worker/src/storyExpiryStore.ts:5`).
- Produces (`apps/worker/src/workerStatusStore.ts`):
  - `export interface WorkerJobSummary { id: string; jobType: 'beitrag' | 'instagram_story'; startedAt?: string; finishedAt?: string; ok?: boolean; error?: string; }`
  - `export interface WorkerStatusSnapshot { updatedAt: string; serverReachable: boolean; lastHeartbeatOkAt: string | null; lastServerError: string | null; activeJob: { id: string; jobType: 'beitrag' | 'instagram_story'; startedAt: string } | null; lastCompletedJob: { id: string; jobType: 'beitrag' | 'instagram_story'; finishedAt: string; ok: boolean } | null; }`
  - `export class WorkerStatusStore { constructor(mediaDir: string, now?: () => Date); recordHeartbeatOk(): void; recordHeartbeatError(error: unknown): void; recordJobStarted(id: string, jobType: 'beitrag' | 'instagram_story'): void; recordJobFinished(id: string, jobType: 'beitrag' | 'instagram_story', ok: boolean, error?: unknown): void; }`
- Produces (`player/Sources/wall-player/main.swift`):
  - Feld `"sinkKind": "ndi" | "null"` (compile-time via `#if WALL_PLAYER_NDI`) in `<mediaDir>/.player-status.json`.

- [ ] **Step 1: Failing tests für `WorkerStatusStore` und `WorkerLoop`-Status-Hooks schreiben**

In `apps/worker/test/workerStatusStore.test.ts`:
- `writesHeartbeatOkAndClearsLastServerError`: prüft `.worker-status.json` nach `recordHeartbeatError(new Error('ECONNREFUSED'))` → `serverReachable === false`, `lastServerError` enthält `'ECONNREFUSED'`, und danach `recordHeartbeatOk()` → `serverReachable === true`, `lastServerError === null`, `lastHeartbeatOkAt !== null`.
- `tracksActiveAndCompletedJobsAtomically`: prüft `recordJobStarted('b1', 'beitrag')` (`activeJob` gesetzt) → `recordJobFinished('b1', 'beitrag', true)` (`activeJob === null`, `lastCompletedJob.ok === true`, keine `.tmp`-Reste).
- `swallowsWriteErrorsWithoutThrowing`: nicht-beschreibbarer Pfad → Methoden werfen nicht.

In `apps/worker/test/workerLoop.test.ts`:
- `updatesWorkerStatusOnHeartbeatAndJobs`: ruft `tickHeartbeat()` (OK + Fehler) und `tickJob()` mit `WorkerStatusStore` auf und prüft die geschriebene `.worker-status.json`.

- [ ] **Step 2: Tests ausführen → FAIL**

Run: `pnpm --filter @videowand/worker test`
Expected: FAIL (`workerStatusStore.js` existiert nicht).

- [ ] **Step 3: `WorkerStatusStore`, `WorkerLoop`-Anbindung und `index.ts` implementieren**

- `apps/worker/src/workerStatusStore.ts`: hält In-Memory-Snapshot, formatiert Fehlertexte auf max. 300 Zeichen gekürzt, persistiert per `writeFileAtomic(join(mediaDir, '.worker-status.json'), ...)` im `try/catch` (Fehler dürfen den Worker niemals abbrechen).
- `apps/worker/src/workerLoop.ts`: ergänzt optionales `statusStore?: WorkerStatusStore` in `WorkerLoopOptions`; `tickHeartbeat()` ruft `recordHeartbeatOk()` / `recordHeartbeatError(error)` auf; `tickJob()` ruft vor/nach `renderJob` `recordJobStarted` / `recordJobFinished` (mit `job.storyId` bzw. `job.beitragId`) auf.
- `apps/worker/src/index.ts`: erzeugt `new WorkerStatusStore(config.mediaDir)` und übergibt ihn an `WorkerLoop`.

- [ ] **Step 4: Worker-Tests & Typecheck verifizieren**

Run: `pnpm --filter @videowand/worker test && pnpm --filter @videowand/worker typecheck`
Expected: Alle Tests PASS, Exit-Code 0.

- [ ] **Step 5: `sinkKind` in `player/Sources/wall-player/main.swift` und Smoke-Check ergänzen**

- `writePlayerStatus` in `player/Sources/wall-player/main.swift` ergänzt `"sinkKind": currentSinkKind()` (`#if WALL_PLAYER_NDI "ndi" #else "null" #endif`).
- `player/Tests/smoke.sh` prüft nach `wait "$PID"` (da `main.swift` beim `SIGTERM` abschließend `writePlayerStatus` ausführt), dass `$WORK/media/.player-status.json` existiert, gültiges JSON ist und `"sinkKind"` in `("ndi", "null")` enthält.

- [ ] **Step 6: Player-Tests & Smoke-Test ausführen**

Run: `cd player && swift test && bash Tests/smoke.sh`
Expected: `PASS: exit 0, max sent = ...`, Exit-Code 0.

- [ ] **Step 7: Commit**

```bash
git add apps/worker/src/workerStatusStore.ts apps/worker/src/workerLoop.ts apps/worker/src/index.ts apps/worker/test/workerStatusStore.test.ts apps/worker/test/workerLoop.test.ts player/Sources/wall-player/main.swift player/Tests/smoke.sh
git commit -m "feat(telemetry): add local worker status file and player sinkKind"
```

---

### Task 2: `mac-app/` Gerüst, `ControlPaths`, `ProcessRunner`, `SecretRedactor`, `LogEngine` & `ErrorClassifier`

**Files:**
- Create: `mac-app/Package.swift`
- Create: `mac-app/Sources/WallControlCore/ControlPaths.swift`
- Create: `mac-app/Sources/WallControlCore/ProcessRunner.swift`
- Create: `mac-app/Sources/WallControlCore/SecretRedactor.swift`
- Create: `mac-app/Sources/WallControlCore/LogEngine.swift`
- Create: `mac-app/Sources/WallControlCore/ErrorClassifier.swift`
- Create: `mac-app/Sources/VideowandApp/main.swift` (minimaler Platzhalter `print("VideowandApp")` bis Task 7)
- Test: `mac-app/Tests/WallControlCoreTests/SecretRedactorTests.swift`
- Test: `mac-app/Tests/WallControlCoreTests/ProcessRunnerTests.swift`
- Test: `mac-app/Tests/WallControlCoreTests/LogEngineTests.swift`
- Test: `mac-app/Tests/WallControlCoreTests/ErrorClassifierTests.swift`

**Interfaces:**
- Produces (`ControlPaths.swift`):
  - `public struct ControlPaths: Equatable, Sendable` mit `homeDirectory`, `binDirectory` (Default `~/Library/Application Support/videowand/bin`), `playerConfigURL`, `workerConfigDir`, `workerEnvURL`, `workerAppURL`, `mediaDirectory` (`~/WallMedia`), `launchAgentsDirectory`, `logsDirectory`, `installerLogURL`, `playerLogURL`, `workerLogURL`, `controlAppBundleURL` (`~/Applications/Videowand.app`), `controlSettingsURL`, `legacyPlayerBinURL` (`/usr/local/bin/wall-player`), `legacyWorkerBinURL` (`/usr/local/bin/wall-worker`), Labels (`playerLabel = "de.hochschule.wall-player"`, `workerLabel = "de.hochschule.wall-worker"`, `controlLabel = "de.hochschule.wall-control"`), `static func live(home: URL = ..., binDirectory: URL? = nil, mediaDirectory: URL? = nil) -> ControlPaths`.
- Produces (`ProcessRunner.swift`):
  - `public struct CommandOutput: Sendable, Equatable { public let exitCode: Int32; public let stdout: String; public let stderr: String }`
  - `public enum ProcessStream: String, Sendable { case stdout, stderr }`
  - `public protocol ProcessRunning: Sendable { func run(executable: String, arguments: [String], workingDirectory: URL?, environment: [String: String], onLine: (@Sendable (ProcessStream, String) -> Void)?) async throws -> CommandOutput }`
  - `public final class LiveProcessRunner: ProcessRunning` (setzt immer Standard-PATH `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`, liest zeilenweise ohne Blockade, beendet Kindprozess bei Task-Cancellation per `SIGTERM` → 0.5 s → `SIGKILL`).
- Produces (`SecretRedactor.swift`):
  - `public struct SecretRedactor: Sendable { public init(secrets: [String] = []); public func adding(secret: String) -> SecretRedactor; public func redact(_ text: String) -> String }`
- Produces (`LogEngine.swift`):
  - `public enum LogSource: String, Codable, CaseIterable, Sendable { case installer, player, worker, system }`
  - `public enum LogLevel: String, Codable, Sendable { case info, warning, error, raw }`
  - `public struct LogEntry: Identifiable, Equatable, Sendable { public let id: UUID; public let timestamp: Date; public let source: LogSource; public let level: LogLevel; public let stepID: String?; public let message: String }`
  - `public final class LogEngine: @unchecked Sendable` (`maxRawEntries = 5000`, `maxInstallerLogBytes = 5_000_000`, `init(installerLogURL: URL, redactor: SecretRedactor = SecretRedactor())`, `updateRedactor(_:)`, `startNewInstallerRun(header: String)`, `appendCompact(source: LogSource, level: LogLevel, stepID: String? = nil, message: String)`, `appendRaw(source: LogSource, level: LogLevel = .raw, stepID: String? = nil, line: String)`, `compactEntries(source: LogSource? = nil) -> [LogEntry]`, `rawEntries(source: LogSource? = nil, search: String = "") -> [LogEntry]`, `diagnosticReport(systemHeader: String) -> String`).
- Produces (`ErrorClassifier.swift`):
  - `public struct ActionableError: Equatable, Sendable { public let title: String; public let reason: String; public let suggestedFix: String; public let relevantLines: [String]; public let canRetryStep: Bool }`
  - `public enum ErrorClassifier { public static func classify(stepID: String, exitCode: Int32?, lines: [String]) -> ActionableError }`

- [ ] **Step 1: `Package.swift` und fehlschlagende Tests anlegen**

- `mac-app/Package.swift`: `swift-tools-version: 5.9`, `platforms: [.macOS(.v14)]`, Library `WallControlCore`, Executable `VideowandApp` (depends on `WallControlCore`), TestTarget `WallControlCoreTests`.
- `SecretRedactorTests`:
  - `testRedactsKnownTokenWithBase64SpecialChars` (Token wie `abc+def/123==` → `***REDACTED***`). *(Review Focus #1)*
  - `testRedactsBearerAndCliFlagAndEnvAssignments` (`Authorization: Bearer xyz`, `--device-token tok`, `--device-token=tok`, `WALL_DEVICE_TOKEN=tok`). *(Review Focus #1)*
- `ProcessRunnerTests`:
  - `testStreamsStdoutAndStderrAndCapturesExitCode` (`/bin/sh -c`).
  - `testInjectsHomebrewAndUsrLocalIntoPath`.
  - `testCancellationTerminatesChildProcess` (startet `sleep 30`, bricht Task ab, Kindprozess terminiert schnell). *(Review Focus #4)*
- `LogEngineTests`:
  - `testCapsRawBufferAt5000Entries`.
  - `testPersistsRedactedInstallerLogAndRotatesOver5MB`.
  - `testDiagnosticReportNeverContainsRawSecret`. *(Review Focus #1)*
- `ErrorClassifierTests`:
  - Tests für die Klassen: `brew missing`, `Node < 20`, `pnpm network/offline`, `sharp native module`, `swift build error`, `launchctl bootstrap`, `HTTP 401`, `TLS error`.

- [ ] **Step 2: Tests ausführen → FAIL**

Run: `cd mac-app && swift test`
Expected: FAIL (fehlende Quelldateien/Typen).

- [ ] **Step 3: Implementierung der 5 Core-Dateien + Platzhalter-`main.swift`**

- Alle 5 Dateien in `mac-app/Sources/WallControlCore/` nach obigen Signaturen und den Regeln der Spec implementieren.

- [ ] **Step 4: Tests ausführen → PASS**

Run: `cd mac-app && swift test --filter "SecretRedactorTests|ProcessRunnerTests|LogEngineTests|ErrorClassifierTests"`
Expected: Alle Tests PASS.

- [ ] **Step 5: Commit**

```bash
git add mac-app
git commit -m "feat(mac-app): package skeleton, process runner, redactor, log engine, error classifier"
```

---

### Task 3: `ConfigStore`, `ServiceManager` & `ServerConnectionTester`

**Files:**
- Create: `mac-app/Sources/WallControlCore/ConfigStore.swift`
- Create: `mac-app/Sources/WallControlCore/ServiceManager.swift`
- Create: `mac-app/Sources/WallControlCore/ServerConnectionTester.swift`
- Test: `mac-app/Tests/WallControlCoreTests/ConfigStoreTests.swift`
- Test: `mac-app/Tests/WallControlCoreTests/ServiceManagerTests.swift`
- Test: `mac-app/Tests/WallControlCoreTests/ServerConnectionTesterTests.swift`

**Interfaces:**
- Consumes: `ControlPaths`, `ProcessRunning`, `LogEngine` (Task 2).
- Produces (`ConfigStore.swift`):
  - `public enum MonitorRotation: String, Codable, CaseIterable, Sendable { case cw, ccw }`
  - `public enum WorkerEncoder: String, Codable, CaseIterable, Sendable { case videotoolbox = "h264_videotoolbox", libx264 }`
  - `public struct WorkerEnvConfig: Equatable, Sendable { public var serverUrl: String; public var deviceToken: String; public var mediaDir: String; public var encoder: WorkerEncoder; public var extraEntries: [String: String]; public var isConfiguredForLaunch: Bool }` (`isConfiguredForLaunch` ist `false` bei leerem Wert oder `https://wall.example.org` bzw. `change-me*`)
  - `public struct PlayerConfigDocument: Codable, Equatable, Sendable` (alle 7 Felder von `PlayerConfig` + `static let defaultValue`)
  - `public struct ControlSettings: Codable, Equatable, Sendable { public var repoPath: String?; public var closeWindowMovesToMenuBar: Bool; public var launchAtLoginInMenuBar: Bool }` (Default `closeWindowMovesToMenuBar = true`, `launchAtLoginInMenuBar = false`)
  - `public final class ConfigStore` (`loadWorkerEnv()`, `saveWorkerEnv(_:)`, `loadPlayerConfig()`, `savePlayerConfig(_:)`, `loadControlSettings()`, `saveControlSettings(_:)` — atomar, `chmod 600` auf `worker.env`).
- Produces (`ServiceManager.swift`):
  - `public enum ServiceRunState: String, Equatable, Sendable { case notInstalled, stopped, running, crashLoop, unknown }`
  - `public struct ServiceState: Equatable, Sendable { public let label: String; public let runState: ServiceRunState; public let pid: Int?; public let lastExitCode: Int32?; public let detail: String }`
  - `public enum LegacyBinaryStatus: Equatable, Sendable { case none, removedAutomatically([URL]), requiresManualSudoCleanup([URL]) }`
  - `public final class ServiceManager` (`renderPlist(template:homePath:binPath:)`, `parseLaunchctlPrint(_:label:)`, `status(label:)`, `installAndStart(label:plistContent:)`, `installDisabled(label:plistContent:)`, `restart(label:)`, `stop(label:)`, `setMenuBarAutostart(enabled:)`, `reconcileLegacyBinaries()`).
- Produces (`ServerConnectionTester.swift`):
  - `public enum ServerTestResult: Equatable, Sendable { case connected(playlistCount: Int), unauthorized, httpError(status: Int), tlsError(String), unreachable(String), invalidURL }`
  - `public final class ServerConnectionTester` (injizierbare `HTTPTransport`-Closure für Tests, nutzt im Produktivbetrieb `URLSession` mit 10 s Timeout und `Authorization: Bearer <token>` gegen `/api/device/playlist`).

- [ ] **Step 1: Failing tests schreiben**

- `ConfigStoreTests`:
  - `testSaveWorkerEnvPreservesCommentsUnknownKeysAndEnforces0600` (vorhandene `# WALL_RENDER_WINDOW_START=01:00`, `WALL_FFMPEG_THREADS=4` bleiben beim URL/Token-Update erhalten; POSIX-Permissions `== 0o600`). *(Review Focus #2)*
  - `testPlaceholderValuesAreNotConfiguredForLaunch` (`https://wall.example.org`, `change-me-too`, leer → `false`; echte URL + Token → `true`).
  - `testPlayerConfigRoundTripPreservesOptionalFields` (`fallbackImage`, `rotations`, `fps`).
- `ServiceManagerTests`:
  - `testRenderPlistReplacesHomeAndBinDir`.
  - `testParseLaunchctlPrintDetectsRunningStoppedAndCrashLoop`.
  - `testMenuBarAutostartWritesAndRemovesControlPlist` (Mock-`ProcessRunner`).
  - `testReconcileLegacyBinariesReportsReadOnlyPathsWithoutThrowing`.
- `ServerConnectionTesterTests`:
  - `testClassifies200Unauthorized500TlsAndTimeout` (per Fake-Transport).

- [ ] **Step 2: Tests ausführen → FAIL**

Run: `cd mac-app && swift test --filter "ConfigStoreTests|ServiceManagerTests|ServerConnectionTesterTests"`
Expected: FAIL.

- [ ] **Step 3: `ConfigStore`, `ServiceManager` und `ServerConnectionTester` implementieren**

- `ConfigStore.saveWorkerEnv`: zeilenweise Aktualisierung bestehender `KEY=VAL`-Zeilen (Kommentare `# ...` und unberührte Keys bleiben exakt erhalten), fehlende Keys anhängen, atomar schreiben (`.tmp` → `rename`) und POSIX `chmod(..., 0o600)`.
- `ServiceManager`: erzeugt `de.hochschule.wall-control.plist` mit `ProgramArguments = [<VideowandApp>, "--menubar"]`, `RunAtLoad = true`, `KeepAlive = false`, validiert erzeugte Plists per `plutil -lint`.

- [ ] **Step 4: Tests ausführen → PASS**

Run: `cd mac-app && swift test --filter "ConfigStoreTests|ServiceManagerTests|ServerConnectionTesterTests"`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add mac-app/Sources/WallControlCore/ConfigStore.swift mac-app/Sources/WallControlCore/ServiceManager.swift mac-app/Sources/WallControlCore/ServerConnectionTester.swift mac-app/Tests/WallControlCoreTests/ConfigStoreTests.swift mac-app/Tests/WallControlCoreTests/ServiceManagerTests.swift mac-app/Tests/WallControlCoreTests/ServerConnectionTesterTests.swift
git commit -m "feat(mac-app): config store, launchctl service manager and connection tester"
```

---

### Task 4: `PrerequisiteChecker` & `InstallerPipeline` (7-Schritt-Engine)

**Files:**
- Create: `mac-app/Sources/WallControlCore/PrerequisiteChecker.swift`
- Create: `mac-app/Sources/WallControlCore/InstallerPipeline.swift`
- Test: `mac-app/Tests/WallControlCoreTests/PrerequisiteCheckerTests.swift`
- Test: `mac-app/Tests/WallControlCoreTests/InstallerPipelineTests.swift`

**Interfaces:**
- Consumes: `ControlPaths`, `ProcessRunning`, `LogEngine`, `ErrorClassifier` (Task 2), `ConfigStore`, `ServiceManager`, `ServerConnectionTester` (Task 3).
- Produces (`PrerequisiteChecker.swift`):
  - `public struct KioskStatus: Equatable, Sendable { public let sleepZero: Bool; public let displaySleepZero: Bool; public let diskSleepZero: Bool; public let rawOutput: String }`
  - `public struct PrerequisiteReport: Equatable, Sendable { public let macOSVersion: String; public let macOSSupported: Bool; public let architecture: String; public let xcodeCLTPresent: Bool; public let homebrewPath: String?; public let nodeVersion: String?; public let nodeMajor: Int?; public let pnpmVersion: String?; public let ffmpegPresent: Bool; public let ffprobePresent: Bool; public let ndiSDKPath: String?; public let kiosk: KioskStatus? }`
  - `public final class PrerequisiteChecker { public init(processRunner: ProcessRunning, fileManager: FileManager = .default, environment: [String: String] = ProcessInfo.processInfo.environment); public func checkAll() async -> PrerequisiteReport; public var brewMissingTools: [String] }`
- Produces (`InstallerPipeline.swift`):
  - `public enum StepID: String, CaseIterable, Codable, Sendable { case prerequisites, configuration, dependencies, worker, player, services, verification }`
  - `public enum StepState: String, Codable, Sendable { case pending, running, succeeded, warning, failed, skipped }`
  - `public struct StepProgress: Identifiable, Equatable, Sendable { public let id: StepID; public let number: Int; public let title: String; public var state: StepState; public var startedAt: Date?; public var endedAt: Date?; public var summaryLines: [String]; public var actionableError: ActionableError? }`
  - `public struct InstallRequest: Equatable, Sendable { public var repoURL: URL; public var serverURL: String; public var deviceToken: String; public var mediaDir: String; public var encoder: WorkerEncoder; public var rotations: [MonitorRotation]; public var runGitPull: Bool; public var forcePnpmInstall: Bool; public var skipConnectionTest: Bool; public var requireNDI: Bool; public var enableMenuBarAutostart: Bool }`
  - `public struct InstallOutcome: Equatable, Sendable { public let overallSuccess: Bool; public let hasWarnings: Bool; public let appRestartRecommended: Bool; public let legacyCleanupCommand: String?; public let homebrewInstallCommand: String? }`
  - `public final class InstallerPipeline` (`run(request:) async -> InstallOutcome`, `resume(from stepID: StepID, request:) async -> InstallOutcome`, Schritt-Callbacks für Live-UI & CLI).

- [ ] **Step 1: Failing tests für Prereqs und die 7-Schritt-Pipeline schreiben**

- `PrerequisiteCheckerTests`:
  - `testDetectsHomebrewNodeVersionFfmpegAndNdiSdk` (Mock-`ProcessRunner` + Temp-NDI-Header).
  - `testFlagsNodeBelow20AsUnsupported`.
  - `testParsesPmsetKioskStatusWithoutBlocking`.
- `InstallerPipelineTests`:
  - `testHappyPathExecutesAll7StepsAndProducesLauncherWithNoSudo` (prüft alle 7 Schritte `succeeded`, `wall-worker` Launcher zeigt auf `ControlPaths.binDirectory`, initial `playlist.json` erstellt).
  - `testMissingHomebrewFailsStep1WithActionableCommand` (liefert offiziellen Homebrew-Befehl, bricht sauber bei Schritt 1 ab).
  - `testMissingNdiProducesWarningByDefaultAndFailsWhenRequireNdiIsSet`.
  - `testPlaceholderConfigInstallsWorkerPlistWithoutStartingAndWarnsSteps6And7`.
  - `testOfflineSkipWithValidConfigStartsWorkerAndWarnsStep7IfUnreachable`.
  - `testSelfUpdateCheckSkipsRebuildWhenMarkerMatchesAndSetsRestartFlagWhenRebuilt`.
  - `testResumeFromFailedStepPreservesEarlierSucceededSteps`. *(Review Focus #4)*

- [ ] **Step 2: Tests ausführen → FAIL**

Run: `cd mac-app && swift test --filter "PrerequisiteCheckerTests|InstallerPipelineTests"`
Expected: FAIL.

- [ ] **Step 3: `PrerequisiteChecker` und `InstallerPipeline` implementieren**

- Exakter Ablauf aller 7 Schritte gemäß Spec Abschnitt 6 inkl. Brew-Auto-Install (`brew install node pnpm ffmpeg` / `corepack enable`), `sharp`-Check (`node -e "import('.../sharp/lib/index.js')"`, Fallback `pnpm rebuild sharp`), `swift build -c release`, LaunchAgent-Regeln, Legacy-`/usr/local/bin`-Check, `.built-commit`-Vergleich (ruft bei Abweichung `<repo>/deploy/mac/build-control-app.sh` über `ProcessRunning` auf) und Health-Check (Schritt 7).

- [ ] **Step 4: Tests ausführen → PASS**

Run: `cd mac-app && swift test --filter "PrerequisiteCheckerTests|InstallerPipelineTests"`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add mac-app/Sources/WallControlCore/PrerequisiteChecker.swift mac-app/Sources/WallControlCore/InstallerPipeline.swift mac-app/Tests/WallControlCoreTests/PrerequisiteCheckerTests.swift mac-app/Tests/WallControlCoreTests/InstallerPipelineTests.swift
git commit -m "feat(mac-app): prerequisite checker and 7-step installer pipeline"
```

---

### Task 5: `RuntimeStatusMonitor` & Inkrementeller `LogFileTailer`

**Files:**
- Create: `mac-app/Sources/WallControlCore/LogFileTailer.swift`
- Create: `mac-app/Sources/WallControlCore/RuntimeStatusMonitor.swift`
- Test: `mac-app/Tests/WallControlCoreTests/LogFileTailerTests.swift`
- Test: `mac-app/Tests/WallControlCoreTests/RuntimeStatusMonitorTests.swift`

**Interfaces:**
- Consumes: `ControlPaths`, `SecretRedactor`, `LogEngine` (Task 2), `ServiceManager`, `ServiceState` (Task 3), `PrerequisiteChecker` (Task 4).
- Produces (`LogFileTailer.swift`):
  - `public struct PlayerStatsLine: Decodable, Equatable, Sendable { public let t: String?; public let sent: Int; public let repeated: Int; public let skippedFiles: Int; public let blackFrames: Int; public let maxSliceMs: Double; public let current: String? }`
  - `public final class LogFileTailer` (`readNewLines(from url: URL) -> [String]` — verfolgt Byte-Offset + Inode/Größe, setzt bei geschrumpfter Datei auf `0` zurück).
- Produces (`RuntimeStatusMonitor.swift`):
  - `public enum OverallHealth: String, Equatable, Sendable { case healthy, warning, error }`
  - `public enum PlayerSinkKind: String, Codable, Equatable, Sendable { case ndi, null, unknown }`
  - `public struct PlayerTelemetry: Equatable, Sendable { public let currentFile: String?; public let positionSeconds: Double; public let ndiActive: Bool; public let sinkKind: PlayerSinkKind; public let calibrationActive: Bool; public let sent: Int; public let repeated: Int; public let skippedFiles: Int; public let blackFrames: Int; public let isFresh: Bool }`
  - `public struct WorkerTelemetry: Equatable, Sendable { public let serverReachable: Bool; public let lastHeartbeatOkAt: Date?; public let lastServerError: String?; public let activeJobDescription: String?; public let isFresh: Bool }`
  - `public struct RuntimeSnapshot: Equatable, Sendable { public let playerService: ServiceState; public let workerService: ServiceState; public let player: PlayerTelemetry?; public let worker: WorkerTelemetry?; public let playlistCount: Int; public let playlistRevision: Int; public let mediaUsedBytes: UInt64; public let diskFreeBytes: UInt64; public let previewImageData: Data?; public let previewModifiedAt: Date?; public let overallHealth: OverallHealth; public let statusSummary: String }`
  - `public final class RuntimeStatusMonitor` (`activeInterval: TimeInterval = 5`, `backgroundInterval: TimeInterval = 25`, `setForegroundActive(_:)`, `refreshOnce() async -> RuntimeSnapshot`, `start()`, `stop()`).

- [ ] **Step 1: Failing tests schreiben**

- `LogFileTailerTests`:
  - `testReadsIncrementallyAndResetsOffsetOnTruncation` (schreibt Zeilen → liest nur neue → verkürzt Datei → liest sauber ab Offset 0). *(Review Focus #3)*
  - `testParsesPlayerJsonStatsLineWithoutEmittingAsError`.
- `RuntimeStatusMonitorTests`:
  - `testReadsHealthyNdiPlayerAndReachableWorker`.
  - `testDistinguishesNullSinkFromStaleOrInactiveNdiAndFallsBackToPlayerLog`.
  - `testHandlesMissingCorruptAndStaleStatusFilesGracefully` (Alter > 30 s + defektes JSON → kein Crash, `isFresh == false`, `overallHealth == .warning`). *(Review Focus #3)*
  - `testLoadsPreviewOnlyWhenForegroundActiveAndMtimeChanged`.

- [ ] **Step 2: Tests ausführen → FAIL**

Run: `cd mac-app && swift test --filter "LogFileTailerTests|RuntimeStatusMonitorTests"`
Expected: FAIL.

- [ ] **Step 3: `LogFileTailer` und `RuntimeStatusMonitor` implementieren**

- `LogFileTailer` redigiert jede gelesene Zeile durch `SecretRedactor` vor Weiterleitung an `LogEngine`.
- `RuntimeStatusMonitor` speist kompakte Ereignisse bei Zustandswechseln (`currentFile` geändert, `sinkKind` gewechselt, Worker `activeJob` gestartet/beendet, `serverReachable` gekippt) sowie Warn-/Fehlerzeilen aus den getailten Logs ins `LogEngine`.

- [ ] **Step 4: Tests ausführen → PASS**

Run: `cd mac-app && swift test --filter "LogFileTailerTests|RuntimeStatusMonitorTests"`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add mac-app/Sources/WallControlCore/LogFileTailer.swift mac-app/Sources/WallControlCore/RuntimeStatusMonitor.swift mac-app/Tests/WallControlCoreTests/LogFileTailerTests.swift mac-app/Tests/WallControlCoreTests/RuntimeStatusMonitorTests.swift
git commit -m "feat(mac-app): runtime status monitor and incremental log tailer"
```

---

### Task 6: CLI-Argument-Parser & Headless `CLIRunner` (`VideowandApp --cli`)

**Files:**
- Create: `mac-app/Sources/WallControlCore/CLIArguments.swift`
- Create: `mac-app/Sources/WallControlCore/CLIRunner.swift`
- Test: `mac-app/Tests/WallControlCoreTests/CLIArgumentsTests.swift`
- Test: `mac-app/Tests/WallControlCoreTests/CLIRunnerTests.swift`

**Interfaces:**
- Consumes: `ControlPaths`, `LogEngine` (Task 2), `ConfigStore` (Task 3), `PrerequisiteChecker`, `InstallerPipeline` (Task 4).
- Produces (`CLIArguments.swift`):
  - `public enum LaunchMode: Equatable, Sendable { case gui, menubar, cli, help }`
  - `public struct CLIOptions: Equatable, Sendable { public let mode: LaunchMode; public let serverURL: String?; public let deviceToken: String?; public let mediaDir: String?; public let binDir: String?; public let repoPath: String?; public let skipConnectionTest: Bool; public let requireNDI: Bool; public let nonInteractive: Bool; public let verbose: Bool }`
  - `public enum CLIArgumentsParser { public static func parse(_ args: [String], environment: [String: String]) throws -> CLIOptions; public static let usageText: String }`
- Produces (`CLIRunner.swift`):
  - `public protocol ConsoleIO: Sendable { var isInteractiveTTY: Bool { get }; func writeStdout(_ text: String); func writeStderr(_ text: String); func readLine(prompt: String, silent: Bool) -> String? }`
  - `public final class CLIRunner { public init(paths: ControlPaths, pipeline: InstallerPipeline, checker: PrerequisiteChecker, configStore: ConfigStore, logEngine: LogEngine, console: ConsoleIO); public func run(options: CLIOptions) async -> Int32 }`

- [ ] **Step 1: Failing tests für CLI-Parsing und Headless-Exit-Codes schreiben**

- `CLIArgumentsTests`:
  - `testParsesAllSpecFlagsAndEnvFallbacks`.
  - `testThrowsUsageErrorOnMissingFlagValueOrUnknownArg`.
- `CLIRunnerTests`:
  - `testReturnsExit2WhenHomebrewIsMissing` (und gibt Installationsbefehl aus). *(Review Focus #5)*
  - `testReturnsExit0WithWarningWhenNdiMissingAndExit2WhenRequireNdi`. *(Review Focus #5)*
  - `testNonInteractiveWithoutTokenSkipsPromptAndLeavesWorkerUnconfigured`. *(Review Focus #5)*
  - `testInteractiveTtyPromptsForMissingUrlAndTokenSilently`.
  - `testVerboseStreamsRawLogsWhileDefaultShowsCompactSteps`.

- [ ] **Step 2: Tests ausführen → FAIL**

Run: `cd mac-app && swift test --filter "CLIArgumentsTests|CLIRunnerTests"`
Expected: FAIL.

- [ ] **Step 3: `CLIArguments` und `CLIRunner` implementieren**

- `LiveConsoleIO` nutzt `isatty(STDIN_FILENO)` sowie `termios` (`~ECHO`) für verdeckte Token-Eingabe.
- Exit-Codes gemäß Spec Abschnitt 5.3: `0` Erfolg / NDI-Warnung, `1` technischer Fehler, `2` fehlende Voraussetzung (Homebrew fehlt oder `--require-ndi` ohne SDK), `64` `EX_USAGE`.

- [ ] **Step 4: Tests ausführen → PASS**

Run: `cd mac-app && swift test --filter "CLIArgumentsTests|CLIRunnerTests"`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add mac-app/Sources/WallControlCore/CLIArguments.swift mac-app/Sources/WallControlCore/CLIRunner.swift mac-app/Tests/WallControlCoreTests/CLIArgumentsTests.swift mac-app/Tests/WallControlCoreTests/CLIRunnerTests.swift
git commit -m "feat(mac-app): CLI argument parser and headless installer runner"
```

---

### Task 7: `VideowandApp` — Entrypoint, `AppState` & AppKit Menubar-Bridge

**Files:**
- Modify: `mac-app/Sources/VideowandApp/main.swift`
- Create: `mac-app/Sources/VideowandApp/AppState.swift`
- Create: `mac-app/Sources/VideowandApp/MenuBarController.swift`
- Create: `mac-app/Sources/VideowandApp/MenuBarPopoverView.swift`

**Interfaces:**
- Consumes: alle `WallControlCore`-Komponenten aus Tasks 2–6.
- Produces:
  - `main.swift`: parst `CLIArgumentsParser.parse(CommandLine.arguments, environment: ...)` **vor** jedem `NSApplication`-/`SwiftUI.App`-Start; bei `.help` Ausgabe + `exit(0)`; bei `.cli` `Task` + `CLIRunner` + `exit(code)`; sonst Start von `VideowandGUIApp.main()` (ohne `@main`-Attribut wegen `main.swift`) mit initialem `startInMenuBar = (mode == .menubar)` und optionalem `--repo`.
  - `@MainActor @Observable final class AppState`: lädt/speichert `repoPath` aus `control-settings.json` (Fallback `~/Videowand`, falls vorhanden), hält `SidebarTab` (`status`, `installer`, `logs`, `settings`), `RuntimeSnapshot`, `steps: [StepProgress]`, `prerequisiteReport`, `compactLogs`, `rawLogs`, `installRequest` (vorbefüllt aus `worker.env`/`config.json`), `appRestartRecommended`, Aktionen (`runInstallation()`, `resumeInstallation(from:)`, `restartPlayer()`, `restartWorker()`, `stopService(_:)`, `testServerConnection()`, `copyDiagnosticsToClipboard()`, `openLogsInFinder()`, `relaunchUpdatedApp()`).
  - `@MainActor final class MenuBarController: NSObject, NSApplicationDelegate, NSWindowDelegate`: verwaltet `NSStatusItem` (CoreGraphics-gezeichnetes 3-Monitor-Template-Icon + Status-Badge Grün/Amber/Rot), `NSPopover` (`MenuBarPopoverView`), Wechsel `.regular` ↔ `.accessory`, Fenster-Schließen-Interception (`closeWindowMovesToMenuBar`), Sync von `RuntimeStatusMonitor.setForegroundActive`.

- [ ] **Step 1: `main.swift`, `AppState.swift`, `MenuBarController.swift` und `MenuBarPopoverView.swift` implementieren**

- `MenuBarController.relaunchUpdatedApp()`: spawnt `/bin/sh -c "sleep 0.5; open -n \"$1\""` auf `Bundle.main.bundleURL.path` (oder `~/Applications/Videowand.app`) und ruft `NSApp.terminate(nil)` auf.
- `MenuBarPopoverView`: zeigt Gesamt-Ampel, NDI/NullSink-Badge, Player-Status + aktueller Clip, Worker-Status + Server-Erreichbarkeit, Buttons `Player neu starten`, `Worker neu starten`, `Logs ansehen`, `Kontroll-Fenster öffnen`, `Kontroll-App beenden` (mit Untertitel „Player & Worker laufen weiter“).

- [ ] **Step 2: Build & `--help`-Smoke-Check ausführen**

Run: `cd mac-app && swift build && swift test && swift run VideowandApp --help`
Expected: Kompiliert fehlerfrei, alle Core-Tests PASS, `--help` gibt Nutzungshinweis aus und beendet sofort ohne GUI mit Exit-Code 0.

- [ ] **Step 3: Commit**

```bash
git add mac-app/Sources/VideowandApp/main.swift mac-app/Sources/VideowandApp/AppState.swift mac-app/Sources/VideowandApp/MenuBarController.swift mac-app/Sources/VideowandApp/MenuBarPopoverView.swift
git commit -m "feat(mac-app): app entrypoint, state store and macOS menubar bridge"
```

---

### Task 8: `VideowandApp` — SwiftUI-Studio-Oberfläche

**Files:**
- Create: `mac-app/Sources/VideowandApp/MainWindowView.swift`
- Create: `mac-app/Sources/VideowandApp/StatusDashboardView.swift`
- Create: `mac-app/Sources/VideowandApp/InstallerView.swift`
- Create: `mac-app/Sources/VideowandApp/LogsView.swift`
- Create: `mac-app/Sources/VideowandApp/SettingsView.swift`

**Interfaces:**
- Consumes: `AppState`, `MenuBarController` (Task 7).
- Produces: vollständige macOS-Studio-UI (`.preferredColorScheme(.dark)`, ruhige dunkle Flächen mit feinen `white.opacity(0.10)`-Rahmen, `monospacedDigit()` für Timer/Zähler) bestehend aus:
  - `MainWindowView`: `NavigationSplitView` (`Status`, `Installation / Update`, `Logs`, `Einstellungen`), Toolbar mit NDI-/Worker-Badges + **„In Menubar“** (`Cmd+M`), Neustart-Banner nach erfolgreichem Self-Update.
  - `StatusDashboardView`: Player-Card (Dienst, `sinkKind`, aktueller Clip + Position, Sent/Repeated/Skipped/Black, Neustart/Stoppen), Live-Vorschau-Card (`.player-preview.jpg` + Playlist-Revision/-Anzahl), Worker-Card (Dienst, Server-Erreichbarkeit, Encoder, aktiver/letzter Job, Neustart/Stoppen/Verbindung testen), Mac-&-Speicher-Card (`~/WallMedia`-Nutzung, Kiosk-Check mit kopierbarem `pmset`-Befehl, Update-Button).
  - `InstallerView`: vollständige 7-Schritt-Liste mit Laufzeit/Status-Symbolen, Konfigurations- & Update-Steuerung (`git pull`-Toggle, Server-URL, maskierter Token mit Einblend-Auge, Medienordner, Encoder, Monitor-Drehungen, Test-Button), geführte Homebrew-/NDI-Hinweis-Karten mit **„Erneut prüfen“**, strukturierten Fehlerkarten + **„Schritt wiederholen“** / **„Ab hier fortsetzen“**, direkt integriertes 2-Stufen-Log.
  - `LogsView`: Segmented-Toggle `Kompakt` / `Detail`, Quellen-Filter (`Alle`, `Installer`, `Player`, `Worker`), Suchfeld, Auto-Scroll-Schalter (pausiert beim Hochscrollen), **„Diagnose kopieren“** (Token-redigiert), **„Im Finder öffnen“**.
  - `SettingsView`: Bearbeitung von `worker.env` & `config.json` + Dienst-Neustart-Hinweis, **„Beim Fensterschließen in Menubar bleiben“**, **„Bei Mac-Login in Menubar starten“** (`de.hochschule.wall-control.plist`), konfigurierter Repo-Pfad.

- [ ] **Step 1: Alle 5 SwiftUI-Views implementieren und in `VideowandGUIApp` verdrahten**

- `MainWindowView` als Fenster-Root in `VideowandGUIApp` (`main.swift`) einbinden.
- Initialen Tab automatisch auf `.installer` setzen, falls noch weder `wall-player` noch `wall-worker` installiert ist, sonst `.status`.

- [ ] **Step 2: Release-Build & Tests verifizieren**

Run: `cd mac-app && swift build -c release && swift test`
Expected: Release-Build und alle Core-Tests PASS.

- [ ] **Step 3: Commit**

```bash
git add mac-app/Sources/VideowandApp
git commit -m "feat(mac-app): SwiftUI studio views for installer, status, logs and settings"
```

---

### Task 9: Packaging, Starter-Skripte & Modernisierung von `deploy/mac/*`

**Files:**
- Modify: `deploy/mac/de.hochschule.wall-player.plist`
- Modify: `deploy/mac/de.hochschule.wall-worker.plist`
- Create: `deploy/mac/build-control-app.sh`
- Create: `deploy/mac/bootstrap.sh`
- Create: `Install Videowand.command`
- Modify: `deploy/mac/install-mac.sh`
- Modify: `deploy/mac/install-player.sh`
- Modify: `deploy/mac/install-worker.sh`
- Modify: `README.md:51-62`

**Interfaces:**
- Consumes: `mac-app/` (`VideowandApp` CLI & GUI, Tasks 6–8).
- Produces:
  - `de.hochschule.wall-player.plist` & `de.hochschule.wall-worker.plist`: verwenden `__BIN_DIR__/wall-player` bzw. `__BIN_DIR__/wall-worker` und `__HOME__`.
  - `deploy/mac/build-control-app.sh`: baut `mac-app` Release, erstellt in `~/Applications/Videowand.app.new` ein vollständiges `.app`-Bundle inkl. `Info.plist` (`de.hochschule.wall-control`), programmatisch gerendertem dunklen 3-Monitor-`.icns` (`sips`/`iconutil` oder kleiner CoreGraphics-Helper), `.built-commit`-Marker, `codesign --force --sign -` und atomarem `.old`-Swap.
  - `Install Videowand.command` (`chmod +x`): prüft `xcode-select -p` (öffnet ggf. `xcode-select --install` + 3-Zeilen-Hinweis), baut falls nötig via `build-control-app.sh` und startet `open "$HOME/Applications/Videowand.app" --args --repo "$REPO"`.
  - `deploy/mac/bootstrap.sh` (`chmod +x`): prüft `xcode-select -p` + `git`, klont/aktualisiert Repo nach `VIDEOWAND_DIR` (Default `~/Videowand`), baut und startet `Videowand.app`.
  - `deploy/mac/install-mac.sh`: baut bei Bedarf `VideowandApp` (`swift build -c release` bzw. `build-control-app.sh`) und führt `VideowandApp --cli "$@"` aus (keine doppelte Bash-Pipeline).
  - `deploy/mac/install-player.sh` & `install-worker.sh`: Default `BIN_DIR="$HOME/Library/Application Support/videowand/bin"` (kein `sudo` nötig), optional `--bin-dir <PFAD>`, ersetzen `__HOME__` und `__BIN_DIR__` in den Plist-Templates.

- [ ] **Step 1: Plist-Templates aktualisieren und `build-control-app.sh`, `Install Videowand.command`, `bootstrap.sh` anlegen**

- Ausführungsrechte (`chmod +x`) auf allen Skripten + `Install Videowand.command` setzen.

- [ ] **Step 2: `install-mac.sh`, `install-player.sh`, `install-worker.sh` und `README.md` aktualisieren**

- `README.md` Abschnitt „2. Mac mini (Player & Render-Worker)“ beschreibt Doppelklick-Start (`Install Videowand.command`), optionalen `bootstrap.sh`-Starter und `deploy/mac/install-mac.sh` für SSH.

- [ ] **Step 3: Syntax-, Plist- und Bundle-Build-Checks ausführen**

Run:
```bash
bash -n deploy/mac/*.sh "Install Videowand.command"
sed -e "s|__HOME__|$HOME|g" -e "s|__BIN_DIR__|$HOME/Library/Application Support/videowand/bin|g" deploy/mac/de.hochschule.wall-player.plist | plutil -lint -
sed -e "s|__HOME__|$HOME|g" -e "s|__BIN_DIR__|$HOME/Library/Application Support/videowand/bin|g" deploy/mac/de.hochschule.wall-worker.plist | plutil -lint -
bash deploy/mac/build-control-app.sh
plutil -lint "$HOME/Applications/Videowand.app/Contents/Info.plist"
codesign --verify --deep --strict "$HOME/Applications/Videowand.app"
```
Expected: Alle Checks melden `OK` / valid, Exit-Code 0.

- [ ] **Step 4: Commit**

```bash
git add "Install Videowand.command" deploy/mac/bootstrap.sh deploy/mac/build-control-app.sh deploy/mac/install-mac.sh deploy/mac/install-player.sh deploy/mac/install-worker.sh deploy/mac/de.hochschule.wall-player.plist deploy/mac/de.hochschule.wall-worker.plist README.md
git commit -m "feat(deploy): add macOS control app bundler, command launcher and thin CLI wrapper"
```

---

### Task 10: Gesamtverifikation & End-to-End-Smoke-Checks

**Files:** keine geplanten Dateiänderungen (reiner Verifikations-Gate vor Abschluss).

- [ ] **Step 1: TypeScript-Workspace bauen, typechecken & Worker testen**

Run:
```bash
pnpm --filter @videowand/worker typecheck && pnpm --filter @videowand/worker test
```
Expected: Typecheck + alle Tests PASS.

- [ ] **Step 2: Player-Tests & Smoke-Check ausführen**

Run:
```bash
cd player && swift test && bash Tests/smoke.sh
```
Expected: `swift test` PASS, `smoke.sh` meldet `PASS: exit 0, max sent = ...`.

- [ ] **Step 3: Mac-App Core-Tests, App-Bundle & Headless-CLI prüfen**

Run:
```bash
cd mac-app && swift test
bash deploy/mac/build-control-app.sh
"$HOME/Applications/Videowand.app/Contents/MacOS/VideowandApp" --help
bash -n deploy/mac/*.sh "Install Videowand.command"
```
Expected: Alle `WallControlCoreTests` PASS, `.app` baut & verifiziert sauber, `--help` beendet ohne GUI mit Exit-Code 0.
