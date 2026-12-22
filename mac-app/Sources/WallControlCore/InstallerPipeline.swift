import Foundation

public enum StepID: String, CaseIterable, Codable, Sendable {
    case prerequisites, configuration, dependencies, worker, player, services, verification

    public var number: Int { (Self.allCases.firstIndex(of: self) ?? 0) + 1 }

    public var title: String {
        switch self {
        case .prerequisites: return "System & Voraussetzungen prüfen"
        case .configuration: return "Server-Verbindung & Geräte-Konfiguration"
        case .dependencies: return "Abhängigkeiten installieren"
        case .worker: return "wall-worker bauen & bereitstellen"
        case .player: return "wall-player bauen & installieren"
        case .services: return "Hintergrunddienste & Kontroll-App einrichten"
        case .verification: return "Funktionsprüfung & Mac-Check"
        }
    }
}

public enum StepState: String, Codable, Sendable {
    case pending, running, succeeded, warning, failed, skipped
}

public struct StepProgress: Identifiable, Equatable, Sendable {
    public let id: StepID
    public let number: Int
    public let title: String
    public var state: StepState
    public var startedAt: Date?
    public var endedAt: Date?
    public var summaryLines: [String]
    public var actionableError: ActionableError?

    public init(id: StepID) {
        self.id = id
        self.number = id.number
        self.title = id.title
        self.state = .pending
        self.summaryLines = []
    }
}

public struct InstallRequest: Equatable, Sendable {
    public var repoURL: URL
    public var serverURL: String
    public var deviceToken: String
    public var mediaDir: String
    public var encoder: WorkerEncoder
    public var rotations: [MonitorRotation]
    public var runGitPull: Bool
    public var forcePnpmInstall: Bool
    public var skipConnectionTest: Bool
    public var requireNDI: Bool
    public var enableMenuBarAutostart: Bool

    /// An empty `serverURL` / `deviceToken` / `mediaDir` keeps the value already stored in `worker.env`.
    /// `encoder` and `rotations` must be supplied explicitly (use `prefilled(repoURL:configStore:)` for updates)
    /// so callers never overwrite an existing wall calibration with defaults by omission.
    public init(repoURL: URL, serverURL: String = "", deviceToken: String = "", mediaDir: String = "",
                encoder: WorkerEncoder, rotations: [MonitorRotation],
                runGitPull: Bool = false, forcePnpmInstall: Bool = false, skipConnectionTest: Bool = false,
                requireNDI: Bool = false, enableMenuBarAutostart: Bool = false) {
        self.repoURL = repoURL
        self.serverURL = serverURL
        self.deviceToken = deviceToken
        self.mediaDir = mediaDir
        self.encoder = encoder
        self.rotations = rotations
        self.runGitPull = runGitPull
        self.forcePnpmInstall = forcePnpmInstall
        self.skipConnectionTest = skipConnectionTest
        self.requireNDI = requireNDI
        self.enableMenuBarAutostart = enableMenuBarAutostart
    }

    /// Loads `serverURL`, `deviceToken`, `mediaDir`, `encoder` and `rotations` from `worker.env` and `config.json`
    /// (falling back to empty strings / `.videotoolbox` / `[.cw, .cw, .cw]` when missing or unreadable).
    public static func prefilled(repoURL: URL, configStore: ConfigStore, runGitPull: Bool = false,
                                 forcePnpmInstall: Bool = false, skipConnectionTest: Bool = false,
                                 requireNDI: Bool = false, enableMenuBarAutostart: Bool = false) -> InstallRequest {
        let env = try? configStore.loadWorkerEnv()
        let player = try? configStore.loadPlayerConfig()
        return InstallRequest(
            repoURL: repoURL,
            serverURL: env?.serverUrl ?? "",
            deviceToken: env?.deviceToken ?? "",
            mediaDir: env?.mediaDir ?? "",
            encoder: env?.encoder ?? .videotoolbox,
            rotations: player?.rotations ?? [.cw, .cw, .cw],
            runGitPull: runGitPull,
            forcePnpmInstall: forcePnpmInstall,
            skipConnectionTest: skipConnectionTest,
            requireNDI: requireNDI,
            enableMenuBarAutostart: enableMenuBarAutostart
        )
    }
}

public struct InstallOutcome: Equatable, Sendable {
    public let overallSuccess: Bool
    public let hasWarnings: Bool
    public let appRestartRecommended: Bool
    public let legacyCleanupCommand: String?
    public let homebrewInstallCommand: String?

    public init(overallSuccess: Bool, hasWarnings: Bool, appRestartRecommended: Bool,
                legacyCleanupCommand: String?, homebrewInstallCommand: String?) {
        self.overallSuccess = overallSuccess
        self.hasWarnings = hasWarnings
        self.appRestartRecommended = appRestartRecommended
        self.legacyCleanupCommand = legacyCleanupCommand
        self.homebrewInstallCommand = homebrewInstallCommand
    }
}

/// The 7-step install/update engine shared by the GUI and `--cli`. Steps stop at the first failure;
/// `resume(from:request:)` re-runs from a step while earlier steps keep their state. Every step re-derives
/// what it needs from disk (worker.env, NDI SDK, node path), so a resume never depends on in-memory results.
public final class InstallerPipeline: @unchecked Sendable {
    public static let homebrewInstallCommand =
        #"/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)""#
    /// Inside the app bundle; holds the `git rev-parse HEAD` the bundle was built from (written by `build-control-app.sh`).
    public static let builtCommitMarkerRelativePath = "Contents/Resources/.built-commit"
    public static let kioskCommand = "sudo pmset -a sleep 0 displaysleep 0 disksleep 0"
    static let ndiDownloadURL = "https://ndi.video"
    static let statusMaxAge: TimeInterval = 30
    static let initialPlaylist = #"{"items":[],"playNow":null,"revision":0}"# + "\n"

    private let paths: ControlPaths
    private let runner: ProcessRunning
    private let logEngine: LogEngine
    private let configStore: ConfigStore
    private let serviceManager: ServiceManager
    private let connectionTester: ServerConnectionTester
    private let checker: PrerequisiteChecker
    private let healthCheckTimeout: TimeInterval
    private let healthCheckPollInterval: TimeInterval

    private let lock = NSLock()
    private var stepStore: [StepProgress] = StepID.allCases.map(StepProgress.init)
    private var stepUpdateHandler: (@Sendable (StepProgress) -> Void)?
    private var outputLineHandler: (@Sendable (StepID, ProcessStream, String) -> Void)?
    private var redactor = SecretRedactor()
    private var isRunning = false
    private var homebrewMissing = false
    private var appRebuilt = false

    public init(paths: ControlPaths, processRunner: ProcessRunning, logEngine: LogEngine, configStore: ConfigStore,
                serviceManager: ServiceManager, connectionTester: ServerConnectionTester,
                prerequisiteChecker: PrerequisiteChecker,
                healthCheckTimeout: TimeInterval = 10, healthCheckPollInterval: TimeInterval = 1) {
        self.paths = paths
        self.runner = processRunner
        self.logEngine = logEngine
        self.configStore = configStore
        self.serviceManager = serviceManager
        self.connectionTester = connectionTester
        self.checker = prerequisiteChecker
        self.healthCheckTimeout = healthCheckTimeout
        self.healthCheckPollInterval = healthCheckPollInterval
    }

    // MARK: public API

    /// Snapshot of all 7 steps in order.
    public var steps: [StepProgress] { withLock { stepStore } }

    /// Called (on an arbitrary thread) whenever a step changes state or gains a summary line.
    public var onStepUpdate: (@Sendable (StepProgress) -> Void)? {
        get { withLock { stepUpdateHandler } }
        set { withLock { stepUpdateHandler = newValue } }
    }

    /// Called (on an arbitrary thread) for every redacted output line of a child process.
    public var onOutputLine: (@Sendable (StepID, ProcessStream, String) -> Void)? {
        get { withLock { outputLineHandler } }
        set { withLock { outputLineHandler = newValue } }
    }

    public func run(request: InstallRequest) async -> InstallOutcome {
        await execute(from: .prerequisites, request: request, isResume: false)
    }

    public func resume(from stepID: StepID, request: InstallRequest) async -> InstallOutcome {
        await execute(from: stepID, request: request, isResume: true)
    }

    // MARK: driver

    private func execute(from start: StepID, request rawRequest: InstallRequest, isResume: Bool) async -> InstallOutcome {
        let alreadyRunning: Bool = withLock {
            if isRunning { return true }
            isRunning = true
            return false
        }
        if alreadyRunning {
            return InstallOutcome(overallSuccess: false, hasWarnings: false, appRestartRecommended: false,
                                  legacyCleanupCommand: nil, homebrewInstallCommand: nil)
        }
        defer { withLock { isRunning = false } }

        var request = rawRequest
        request.serverURL = request.serverURL.trimmingCharacters(in: .whitespacesAndNewlines)
        request.deviceToken = request.deviceToken.trimmingCharacters(in: .whitespacesAndNewlines)
        request.mediaDir = request.mediaDir.trimmingCharacters(in: .whitespacesAndNewlines)
        registerSecrets(request)

        logEngine.startNewInstallerRun(header: isResume
            ? "Fortsetzen ab Schritt \(start.number)/7: \(start.title)" : "Installation gestartet")
        resetSteps(from: start)

        for id in StepID.allCases where id.number >= start.number {
            if Task.isCancelled {
                finish(id, state: .failed, error: Self.cancelledError)
                break
            }
            guard await perform(id, request: request) else { break }
        }
        return makeOutcome(from: start)
    }

    /// Registers the requested and the currently stored device token before anything is logged.
    private func registerSecrets(_ request: InstallRequest) {
        var secrets = [request.deviceToken]
        if let stored = try? configStore.loadWorkerEnv().deviceToken {
            secrets.append(stored.trimmingCharacters(in: .whitespacesAndNewlines))
        }
        let updated: SecretRedactor = withLock {
            for secret in secrets where !secret.isEmpty { redactor = redactor.adding(secret: secret) }
            return redactor
        }
        logEngine.updateRedactor(updated)
    }

    private func resetSteps(from start: StepID) {
        let reset: [StepProgress] = withLock {
            for index in stepStore.indices where stepStore[index].id.number >= start.number {
                stepStore[index] = StepProgress(id: stepStore[index].id)
            }
            if start.number <= StepID.prerequisites.number { homebrewMissing = false }
            if start.number <= StepID.services.number { appRebuilt = false }
            return stepStore.filter { $0.id.number >= start.number }
        }
        let handler = onStepUpdate
        reset.forEach { handler?($0) }
    }

    /// Runs one step and records its final state. Returns `false` when the pipeline must stop.
    private func perform(_ id: StepID, request: InstallRequest) async -> Bool {
        update(id) {
            $0.state = .running
            $0.startedAt = Date()
        }
        logEngine.appendCompact(source: .installer, level: .info, stepID: id.rawValue,
                                message: "Schritt \(id.number)/7: \(id.title)")
        let ctx = StepContext(id: id)
        do {
            switch id {
            case .prerequisites: try await checkPrerequisites(ctx, request)
            case .configuration: try await configure(ctx, request)
            case .dependencies: try await installDependencies(ctx, request)
            case .worker: try await buildWorker(ctx, request)
            case .player: try await buildPlayer(ctx, request)
            case .services: try await setUpServices(ctx, request)
            case .verification: try await verify(ctx, request)
            }
            finish(id, state: ctx.hasWarning ? .warning : .succeeded, error: ctx.warningError)
            return true
        } catch is CancellationError {
            finish(id, state: .failed, error: Self.cancelledError)
        } catch let failure as StepFailure {
            finish(id, state: .failed, error: failure.error)
        } catch {
            finish(id, state: .failed, error: classify(ctx, exitCode: nil, extra: [redact(Self.describe(error))]))
        }
        return false
    }

    private func makeOutcome(from start: StepID) -> InstallOutcome {
        let (all, brewMissing, rebuilt) = withLock { (stepStore, homebrewMissing, appRebuilt) }
        let finished: Set<StepState> = [.succeeded, .warning, .skipped]
        let success = !all.contains { $0.state == .failed }
            && all.filter { $0.id.number >= start.number }.allSatisfy { finished.contains($0.state) }
        let servicesReached = all.first { $0.id == .services }?.state != .pending
        let leftovers = servicesReached ? legacyLeftovers() : []
        return InstallOutcome(
            overallSuccess: success,
            hasWarnings: all.contains { $0.state == .warning },
            appRestartRecommended: rebuilt,
            legacyCleanupCommand: leftovers.isEmpty ? nil : Self.legacyCleanupCommand(leftovers),
            homebrewInstallCommand: brewMissing ? Self.homebrewInstallCommand : nil)
    }

    // MARK: step 1 – prerequisites

    private func checkPrerequisites(_ ctx: StepContext, _ request: InstallRequest) async throws {
        var report = await checker.checkAll()
        // The checker maps every failed probe to "absent"; a cancel must not read as a missing tool.
        try Task.checkCancellation()
        note(ctx, "macOS \(report.macOSVersion) (\(report.architecture))")
        guard report.macOSSupported else {
            throw StepFailure(title: "macOS ist zu alt",
                              reason: "Gefunden: macOS \(report.macOSVersion). Benötigt wird macOS 14 (Sonoma) oder neuer.",
                              fix: "macOS über Systemeinstellungen → Allgemein → Softwareupdate aktualisieren und erneut prüfen.")
        }
        guard report.xcodeCLTPresent else {
            throw StepFailure(title: "Xcode Command Line Tools fehlen",
                              reason: "Ohne die Command Line Tools können Swift und native Node-Module nicht gebaut werden.",
                              fix: "Im Terminal „xcode-select --install“ ausführen, Installation abschließen und erneut prüfen.")
        }
        note(ctx, "Xcode Command Line Tools vorhanden")
        // Homebrew is only needed to install missing tools; its installer rejects Intel Macs.
        if let brew = report.homebrewPath {
            note(ctx, "Homebrew: \(brew)")
        }
        if !report.brewMissingTools.isEmpty {
            guard let brew = report.homebrewPath else {
                if report.architecture == "x86_64" {
                    throw StepFailure(title: "Werkzeuge fehlen",
                                      reason: "Homebrew lässt sich auf Intel-Macs nicht mehr installieren.",
                                      fix: "Von Hand installieren: \(report.brewMissingTools.joined(separator: ", ")) (ffmpeg samt ffprobe nach /usr/local/bin) – danach „Erneut prüfen“.")
                }
                withLock { homebrewMissing = true }
                throw StepFailure(title: "Homebrew fehlt",
                                  reason: "Homebrew installiert Node.js, pnpm und ffmpeg. Die Homebrew-Installation fragt ggf. nach dem Admin-Passwort und muss deshalb im Terminal laufen.",
                                  fix: "Im Terminal ausführen: \(Self.homebrewInstallCommand) – danach „Erneut prüfen“.",
                                  lines: [Self.homebrewInstallCommand])
            }

            var missing = report.brewMissingTools
            if report.nodeVersion != nil && !report.nodeSupported && missing.contains("node") {
                note(ctx, "Aktualisiere Node.js (\(report.nodeVersion ?? "")) per Homebrew: brew upgrade node")
                try await command(ctx, brew, ["upgrade", "node"], check: false)
                report = await checker.checkAll()
                try Task.checkCancellation()
                missing = report.brewMissingTools
            }
            if !missing.isEmpty {
                note(ctx, "Installiere per Homebrew: \(missing.joined(separator: ", "))")
                try await command(ctx, brew, ["install"] + missing)
                report = await checker.checkAll()
                try Task.checkCancellation()
                if report.pnpmVersion == nil, report.nodeSupported {
                    note(ctx, "pnpm fehlt weiterhin – aktiviere es über corepack")
                    // A missing corepack is reported by the re-check below as "pnpm fehlt".
                    try await command(ctx, "corepack", ["enable"], check: false)
                    report = await checker.checkAll()
                    try Task.checkCancellation()
                }
            }
        }
        guard let nodeVersion = report.nodeVersion else {
            throw StepFailure(title: "Node.js fehlt", reason: "Der Befehl „node“ wurde nicht gefunden.",
                              fix: "Im Terminal „brew install node“ ausführen und erneut prüfen.")
        }
        guard report.nodeSupported else {
            throw StepFailure(title: "Node.js ist zu alt (benötigt ≥ 20)",
                              reason: "Gefunden: Node.js \(nodeVersion) – möglicherweise steht eine ältere Version früher im PATH.",
                              fix: "Mit „brew install node“ aktuelles Node.js installieren, ältere Versionen (nvm, Installer) entfernen, dann erneut prüfen.")
        }
        note(ctx, "Node.js \(nodeVersion)")
        guard let pnpm = report.pnpmVersion else {
            throw StepFailure(title: "pnpm fehlt", reason: "Der Befehl „pnpm“ wurde nicht gefunden.",
                              fix: "Im Terminal „corepack enable“ oder „brew install pnpm“ ausführen und erneut prüfen.")
        }
        note(ctx, "pnpm \(pnpm)")
        guard report.ffmpegPresent, report.ffprobePresent else {
            throw StepFailure(title: "ffmpeg/ffprobe fehlt", reason: "Der Worker benötigt ffmpeg und ffprobe zum Rendern.",
                              fix: "Im Terminal „brew install ffmpeg“ ausführen und erneut prüfen.")
        }
        note(ctx, "ffmpeg & ffprobe vorhanden")

        if let sdk = report.ndiSDKPath {
            note(ctx, "NDI SDK for Apple: \(sdk)")
        } else if request.requireNDI {
            throw StepFailure(title: "NDI SDK for Apple fehlt",
                              reason: "Ohne NDI SDK sendet wall-player keine NDI-Signale an die Monitore.",
                              fix: "NDI SDK for Apple von \(Self.ndiDownloadURL) installieren (Standardpfad „/Library/NDI SDK for Apple“ oder NDI_SDK_DIR setzen) und erneut prüfen.")
        } else {
            warn(ctx, "NDI SDK for Apple fehlt – wall-player läuft zunächst im stummen NullSink-Testmodus. Download: \(Self.ndiDownloadURL)")
        }
    }

    // MARK: step 2 – configuration

    private func configure(_ ctx: StepContext, _ request: InstallRequest) async throws {
        let rawMediaDir = request.mediaDir.trimmingCharacters(in: .whitespacesAndNewlines)
        if !rawMediaDir.isEmpty, !Self.isAbsoluteMediaDirInput(rawMediaDir) {
            throw StepFailure(title: "Medienordner ungültig",
                              reason: "Relative Pfade wie „\(rawMediaDir)“ sind nicht zulässig.",
                              fix: "Bitte einen absoluten Pfad (z. B. ~/WallMedia oder /Users/.../WallMedia) angeben.")
        }
        var env = try configStore.loadWorkerEnv()
        if !request.serverURL.isEmpty { env.serverUrl = request.serverURL }
        if !request.deviceToken.isEmpty { env.deviceToken = request.deviceToken }
        let mediaDir = resolvedMediaDir(request, stored: env)
        env.mediaDir = mediaDir.path
        env.encoder = request.encoder

        let configured = env.isConfiguredForLaunch
        if configured, ServerConnectionTester.playlistURL(from: env.serverUrl) == nil {
            throw StepFailure(title: "Server-URL ungültig",
                              reason: "„\(redact(env.serverUrl))“ ist keine gültige http(s)-Adresse.",
                              fix: "Vollständige Server-URL eintragen, z. B. https://wall.hochschule.de, und Schritt wiederholen.")
        }
        guard request.rotations.count == PlayerConfigDocument.senderCount else {
            throw StepFailure(title: "Monitor-Drehungen unvollständig",
                              reason: "Es werden genau 3 Drehungen (cw/ccw) benötigt, angegeben wurden \(request.rotations.count).",
                              fix: "Für jeden der 3 Monitore eine Drehung wählen und Schritt wiederholen.")
        }

        try configStore.saveWorkerEnv(env)
        note(ctx, "worker.env gespeichert (chmod 600)")

        let playerConfigExists = FileManager.default.fileExists(atPath: paths.playerConfigURL.path)
        var player: PlayerConfigDocument
        do {
            player = try configStore.loadPlayerConfig()
        } catch {
            throw StepFailure(title: "config.json ist ungültig",
                              reason: "\(paths.playerConfigURL.path) kann nicht gelesen werden: \(Self.describe(error))",
                              fix: "Datei korrigieren oder löschen (sie wird dann neu angelegt) und Schritt wiederholen.")
        }
        let original = player
        player.mediaDir = mediaDir.path
        player.rotations = request.rotations
        if !playerConfigExists || player != original {
            try configStore.savePlayerConfig(player)
            note(ctx, "Player-Konfiguration gespeichert")
        } else {
            note(ctx, "Player-Konfiguration unverändert")
        }
        try FileManager.default.createDirectory(at: mediaDir, withIntermediateDirectories: true)
        note(ctx, "Medienordner: \(mediaDir.path)")

        guard configured else {
            note(ctx, "Server-URL oder Geräte-Token fehlen – wall-worker wird installiert, aber noch nicht gestartet.")
            return
        }
        if request.skipConnectionTest {
            note(ctx, "Verbindungstest übersprungen (Offline-Test)")
            return
        }
        switch await connectionTester.test(serverURL: env.serverUrl, token: env.deviceToken) {
        case .connected(let count):
            note(ctx, "Verbunden (HTTP 200, \(count) Playlist-Einträge)")
        case .unauthorized:
            warn(ctx, "Token ungültig (HTTP 401)", error: ActionableError(
                title: "Server meldet HTTP 401 (nicht autorisiert)", reason: "Der Server hat das Geräte-Token abgelehnt.",
                suggestedFix: "Geräte-Token im Server-Adminbereich prüfen bzw. neu erzeugen und eintragen.",
                relevantLines: [], canRetryStep: true))
        case .httpError(let status):
            warn(ctx, "Unerwarteter Server-Status (HTTP \(status)) – wall-worker wird trotzdem gestartet.")
        case .tlsError(let message):
            warn(ctx, "TLS-/Zertifikatsfehler: \(message)")
        case .unreachable(let message):
            warn(ctx, "Server nicht erreichbar (\(message)) – wall-worker verbindet sich, sobald der Server erreichbar ist.")
        case .invalidURL:
            throw StepFailure(title: "Server-URL ungültig", reason: "Die Server-URL ist keine gültige http(s)-Adresse.",
                              fix: "Vollständige Server-URL eintragen und Schritt wiederholen.")
        }
    }

    // MARK: step 3 – dependencies

    private func installDependencies(_ ctx: StepContext, _ request: InstallRequest) async throws {
        let repo = request.repoURL.path
        if request.runGitPull {
            let status = try await command(ctx, "/usr/bin/git", ["-C", repo, "status", "--porcelain"])
            if status.stdout.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                try await command(ctx, "/usr/bin/git", ["-C", repo, "pull", "--ff-only"])
                note(ctx, "Repo aktualisiert (git pull --ff-only)")
            } else {
                warn(ctx, "Lokale Änderungen im Repo – git pull übersprungen")
            }
        }
        if !request.forcePnpmInstall, nodeModulesUpToDate(request.repoURL) {
            note(ctx, "node_modules ist aktuell – pnpm install übersprungen")
            return
        }
        // Filtered to the worker graph + workspace root: an unfiltered install would also build server-only
        // native deps (better-sqlite3), which fail on Node versions without prebuilds (e.g. Node 26).
        try await command(ctx, "pnpm", ["--dir", repo, "--filter", "@videowand/worker...", "--filter", "{.}",
                                        "install", "--frozen-lockfile"])
        note(ctx, "Abhängigkeiten installiert")
    }

    /// `node_modules/.modules.yaml` is rewritten by every `pnpm install`; newer than the lockfile means current.
    private func nodeModulesUpToDate(_ repo: URL) -> Bool {
        let fm = FileManager.default
        let marker = repo.appendingPathComponent("node_modules/.modules.yaml").path
        let lockfile = repo.appendingPathComponent("pnpm-lock.yaml").path
        guard let installed = (try? fm.attributesOfItem(atPath: marker))?[.modificationDate] as? Date,
              let locked = (try? fm.attributesOfItem(atPath: lockfile))?[.modificationDate] as? Date else { return false }
        return installed >= locked
    }

    // MARK: step 4 – worker

    private func buildWorker(_ ctx: StepContext, _ request: InstallRequest) async throws {
        let fm = FileManager.default
        let repo = request.repoURL.path
        try await command(ctx, "pnpm", ["--dir", repo, "--filter", "@videowand/shared", "build"])
        try await command(ctx, "pnpm", ["--dir", repo, "--filter", "@videowand/worker", "build"])
        note(ctx, "@videowand/shared und @videowand/worker gebaut")

        let app = paths.workerAppURL
        let stage = paths.workerConfigDir.appendingPathComponent("app.new", isDirectory: true)
        try fm.createDirectory(at: paths.workerConfigDir, withIntermediateDirectories: true)
        try? fm.removeItem(at: stage)
        try await command(ctx, "pnpm", ["--dir", repo, "--filter", "@videowand/worker", "deploy", "--prod", "--legacy", stage.path])
        try? fm.removeItem(at: app)
        try fm.moveItem(at: stage, to: app)
        note(ctx, "Produktions-Bundle bereitgestellt: \(app.path)")

        // `which` yields the stable Homebrew symlink (/opt/homebrew/bin/node); `process.execPath` would pin the
        // versioned Cellar path, which the next `brew upgrade node` deletes.
        let nodeOut = try await command(ctx, "/usr/bin/which", ["node"])
        let nodeBin = nodeOut.stdout.split(whereSeparator: \.isNewline).first.map {
            $0.trimmingCharacters(in: .whitespaces)
        } ?? ""
        guard nodeBin.hasPrefix("/") else {
            throw StepFailure(title: "Node.js-Pfad nicht ermittelbar", reason: "„which node“ lieferte keinen Pfad.",
                              fix: "Node.js-Installation prüfen (brew reinstall node) und Schritt wiederholen.")
        }

        let sharpEntry = app.appendingPathComponent("node_modules/sharp/lib/index.js").path
        let probe = ["-e", "import(\(Self.jsString(sharpEntry)))"]
        if try await command(ctx, nodeBin, probe, check: false).exitCode != 0 {
            note(ctx, "sharp-Modul passt nicht zur Architektur – baue es neu (pnpm rebuild sharp)")
            let rebuild = try await command(ctx, "pnpm", ["rebuild", "sharp"], cwd: app, check: false)
            let recheck = try await command(ctx, nodeBin, probe, check: false)
            if rebuild.exitCode != 0 || recheck.exitCode != 0 {
                warn(ctx, "sharp konnte nicht automatisch neu gebaut werden – Bildverarbeitung kann fehlschlagen.",
                     error: classify(ctx, exitCode: recheck.exitCode, extra: []))
            } else {
                note(ctx, "sharp neu gebaut")
            }
        }

        let launcher = paths.binDirectory.appendingPathComponent("wall-worker")
        try writeExecutable(Data(Self.workerLauncher(node: nodeBin, app: app, envFile: paths.workerEnvURL).utf8), to: launcher)
        note(ctx, "Launcher geschrieben: \(launcher.path)")
    }

    static func workerLauncher(node: String, app: URL, envFile: URL) -> String {
        """
        #!/usr/bin/env bash
        # Generated by the Videowand installer. Loads worker.env and starts wall-worker.
        set -euo pipefail
        export PATH="\(LiveProcessRunner.standardPath):$PATH"
        ENV_FILE=\(shellQuote(envFile.path))
        if [ -f "$ENV_FILE" ]; then
          set -a
          # shellcheck disable=SC1090
          . "$ENV_FILE"
          set +a
        fi
        exec \(shellQuote(node)) \(shellQuote(app.appendingPathComponent("dist/index.js").path)) "$@"

        """
    }

    // MARK: step 5 – player

    private func buildPlayer(_ ctx: StepContext, _ request: InstallRequest) async throws {
        var environment: [String: String] = [:]
        if let sdk = checker.detectNDISDK() {
            environment["NDI_SDK_DIR"] = sdk
            note(ctx, "Baue mit NDI SDK: \(sdk)")
        } else {
            note(ctx, "Baue ohne NDI SDK (NullSink-Testmodus)")
        }
        let package = request.repoURL.appendingPathComponent("player", isDirectory: true).path
        let buildArgs = ["build", "-c", "release", "--package-path", package]
        try await command(ctx, "swift", buildArgs, env: environment)
        let binOut = try await command(ctx, "swift", buildArgs + ["--show-bin-path"], env: environment)
        let binPath = binOut.stdout.split(whereSeparator: \.isNewline).last.map {
            $0.trimmingCharacters(in: .whitespaces)
        } ?? ""
        let built = URL(fileURLWithPath: binPath).appendingPathComponent("wall-player")
        guard !binPath.isEmpty, FileManager.default.fileExists(atPath: built.path) else {
            throw StepFailure(title: "wall-player-Binary nicht gefunden",
                              reason: "Nach dem Build fehlt \(built.path).",
                              fix: "Detail-Log prüfen und Schritt wiederholen.")
        }
        let target = paths.binDirectory.appendingPathComponent("wall-player")
        try writeExecutable(try Data(contentsOf: built), to: target)
        note(ctx, "wall-player installiert: \(target.path)")

        let mediaDir = resolvedMediaDir(request, stored: try? configStore.loadWorkerEnv())
        let playlist = mediaDir.appendingPathComponent("playlist.json")
        if !FileManager.default.fileExists(atPath: playlist.path) {
            try FileManager.default.createDirectory(at: mediaDir, withIntermediateDirectories: true)
            try Data(Self.initialPlaylist.utf8).write(to: playlist, options: .atomic)
            note(ctx, "Leere playlist.json angelegt")
        }
    }

    // MARK: step 6 – services & control app

    private func setUpServices(_ ctx: StepContext, _ request: InstallRequest) async throws {
        let home = paths.homeDirectory.path
        let bin = paths.binDirectory.path
        let playerPlist = serviceManager.renderPlist(
            template: try plistTemplate(ControlPaths.playerLabel, request), homePath: home, binPath: bin)
        let workerPlist = serviceManager.renderPlist(
            template: try plistTemplate(ControlPaths.workerLabel, request), homePath: home, binPath: bin)
        try FileManager.default.createDirectory(at: paths.logsDirectory, withIntermediateDirectories: true)

        try await service(ctx) {
            try await self.serviceManager.installAndStart(label: ControlPaths.playerLabel, plistContent: playerPlist)
        }
        note(ctx, "wall-player als Hintergrunddienst gestartet")

        if try configStore.loadWorkerEnv().isConfiguredForLaunch {
            try await service(ctx) {
                try await self.serviceManager.installAndStart(label: ControlPaths.workerLabel, plistContent: workerPlist)
            }
            note(ctx, "wall-worker als Hintergrunddienst gestartet")
        } else {
            try await service(ctx) {
                try await self.serviceManager.installDisabled(label: ControlPaths.workerLabel, plistContent: workerPlist)
            }
            warn(ctx, "wall-worker installiert, aber nicht gestartet – Server-URL oder Geräte-Token fehlen (Schritt 2).")
        }

        switch serviceManager.reconcileLegacyBinaries() {
        case .none:
            break
        case .removedAutomatically(let urls):
            note(ctx, "Alte Dateien entfernt: \(urls.map(\.path).joined(separator: ", "))")
        case .requiresManualSudoCleanup(let urls):
            warn(ctx, "Alte Dateien in /usr/local/bin brauchen Admin-Rechte zum Entfernen: \(Self.legacyCleanupCommand(urls))")
        }

        try await updateControlApp(ctx, request)

        if request.enableMenuBarAutostart {
            try await service(ctx) { try await self.serviceManager.setMenuBarAutostart(enabled: true) }
            note(ctx, "Menubar-Autostart eingerichtet")
        }
    }

    private func plistTemplate(_ label: String, _ request: InstallRequest) throws -> String {
        let url = request.repoURL.appendingPathComponent("deploy/mac/\(label).plist")
        guard let text = try? String(contentsOf: url, encoding: .utf8) else {
            throw StepFailure(title: "LaunchAgent-Vorlage fehlt", reason: "\(url.path) wurde nicht gefunden.",
                              fix: "Repo-Pfad prüfen bzw. Repo aktualisieren und Schritt wiederholen.")
        }
        return text
    }

    /// Rebuilds `Videowand.app` through `build-control-app.sh` when its `.built-commit` marker differs from HEAD.
    private func updateControlApp(_ ctx: StepContext, _ request: InstallRequest) async throws {
        let repo = request.repoURL
        let head = try await command(ctx, "/usr/bin/git", ["-C", repo.path, "rev-parse", "HEAD"], check: false)
        let commit = head.stdout.trimmingCharacters(in: .whitespacesAndNewlines)
        guard head.exitCode == 0, !commit.isEmpty else {
            note(ctx, "Repo-Stand nicht ermittelbar – Kontroll-App-Update übersprungen")
            return
        }
        let marker = paths.controlAppBundleURL.appendingPathComponent(Self.builtCommitMarkerRelativePath)
        let built = (try? String(contentsOf: marker, encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines)
        if built == commit {
            note(ctx, "Kontroll-App ist aktuell")
            return
        }
        let script = repo.appendingPathComponent("deploy/mac/build-control-app.sh")
        guard FileManager.default.fileExists(atPath: script.path) else {
            warn(ctx, "deploy/mac/build-control-app.sh fehlt – Kontroll-App nicht aktualisiert")
            return
        }
        note(ctx, "Kontroll-App wird neu gebaut …")
        let out = try await command(ctx, "/bin/bash", [script.path], check: false)
        if out.exitCode == 0 {
            withLock { appRebuilt = true }
            note(ctx, "Kontroll-App aktualisiert – nach Abschluss neu starten")
        } else {
            warn(ctx, "Kontroll-App konnte nicht neu gebaut werden", error: classify(ctx, exitCode: out.exitCode, extra: []))
        }
    }

    // MARK: step 7 – verification

    private struct Health {
        var player: ServiceState
        var worker: ServiceState?
        var playerStatusFresh = false
        var sinkKind: String?
        var workerReachable: Bool?

        func settled(workerConfigured: Bool) -> Bool {
            guard player.runState == .running, playerStatusFresh else { return false }
            guard workerConfigured else { return true }
            return worker?.runState == .running && workerReachable == true
        }
    }

    private func verify(_ ctx: StepContext, _ request: InstallRequest) async throws {
        let stored = try? configStore.loadWorkerEnv()
        let workerConfigured = stored?.isConfiguredForLaunch ?? false
        let mediaDir = resolvedMediaDir(request, stored: stored)
        let deadline = Date().addingTimeInterval(healthCheckTimeout)
        var health = await readHealth(mediaDir: mediaDir, workerConfigured: workerConfigured)
        while !health.settled(workerConfigured: workerConfigured), Date() < deadline {
            try await Task.sleep(nanoseconds: UInt64(max(healthCheckPollInterval, 0.01) * 1_000_000_000))
            health = await readHealth(mediaDir: mediaDir, workerConfigured: workerConfigured)
        }
        // `ServiceManager.status` swallows errors; a cancel must not be judged as a stopped service.
        try Task.checkCancellation()

        guard health.player.runState == .running else {
            throw StepFailure(title: "wall-player läuft nicht", reason: "Status: \(health.player.detail).",
                              fix: "~/Library/Logs/wall-player.log prüfen, dann Schritt 6 erneut ausführen.")
        }
        note(ctx, "wall-player \(health.player.detail)")
        if !health.playerStatusFresh {
            warn(ctx, "wall-player meldet keinen aktuellen Status (.player-status.json fehlt oder ist älter als 30 s)")
        } else if health.sinkKind == "ndi" {
            note(ctx, "NDI aktiv")
        } else if health.sinkKind == "simulation" {
            warn(ctx, "NDI aktiv (Simulation): wall-player zeigt ein Fenster und sendet kein NDI – auf dem echten Mac mini "
                 + "„simulation“ in config.json ausschalten.")
        } else if health.sinkKind == "null" {
            warn(ctx, "wall-player läuft ohne NDI (NullSink-Testmodus) – NDI SDK installieren und Schritt 5 wiederholen.")
        } else {
            note(ctx, "Ausgabemodus unbekannt (älteres wall-player-Binary)")
        }

        if workerConfigured {
            guard let worker = health.worker, worker.runState == .running else {
                throw StepFailure(title: "wall-worker läuft nicht",
                                  reason: "Status: \(health.worker?.detail ?? "unbekannt").",
                                  fix: "~/Library/Logs/wall-worker.log prüfen, dann Schritt 6 erneut ausführen.")
            }
            note(ctx, "wall-worker \(worker.detail)")
            switch health.workerReachable {
            case true?: note(ctx, "wall-worker erreicht den Server")
            case false?: warn(ctx, "wall-worker läuft, erreicht den Server aber (noch) nicht")
            case nil: warn(ctx, "wall-worker läuft, meldet aber noch keinen aktuellen Status")
            }
        } else {
            warn(ctx, "wall-worker nicht gestartet – Server-URL oder Geräte-Token fehlen")
        }

        let leftovers = legacyLeftovers()
        if !leftovers.isEmpty {
            warn(ctx, "Alte Dateien in /usr/local/bin entfernen: \(Self.legacyCleanupCommand(leftovers))")
        }

        // Kiosk check: informational only, never changes the step state.
        if let kiosk = await checker.kioskStatus() {
            note(ctx, kiosk.allZero ? "Ruhezustand ist deaktiviert"
                 : "Empfehlung: Ruhezustand deaktivieren mit „\(Self.kioskCommand)“")
        }
        note(ctx, "Erinnerung: Automatische Anmeldung aktivieren und Bildschirmschoner ausschalten (Systemeinstellungen)")
    }

    private func readHealth(mediaDir: URL, workerConfigured: Bool) async -> Health {
        var health = Health(player: await serviceManager.status(label: ControlPaths.playerLabel))
        if workerConfigured { health.worker = await serviceManager.status(label: ControlPaths.workerLabel) }
        if let player = Self.freshStatus(at: mediaDir.appendingPathComponent(".player-status.json")) {
            health.playerStatusFresh = true
            health.sinkKind = player["sinkKind"] as? String
        }
        if let worker = Self.freshStatus(at: mediaDir.appendingPathComponent(".worker-status.json")) {
            health.workerReachable = worker["serverReachable"] as? Bool
        }
        return health
    }

    /// The JSON object of a status file whose `updatedAt` is at most 30 s old; `nil` when missing, corrupt or stale.
    static func freshStatus(at url: URL, now: Date = Date()) -> [String: Any]? {
        guard let data = try? Data(contentsOf: url),
              let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let stamp = object["updatedAt"] as? String, let updated = parseISODate(stamp),
              abs(now.timeIntervalSince(updated)) <= statusMaxAge else { return nil }
        return object
    }

    /// Accepts both the player's `2026-12-17T10:00:00Z` and the worker's `2026-12-17T10:00:00.123Z`.
    static func parseISODate(_ text: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = formatter.date(from: text) { return date }
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.date(from: text)
    }

    // MARK: helpers – commands & errors

    /// Runs a child process, streaming redacted lines to the log, the step's error context and `onOutputLine`.
    /// With `check`, a non-zero exit or a missing tool fails the step through `ErrorClassifier`.
    @discardableResult
    private func command(_ ctx: StepContext, _ executable: String, _ arguments: [String], cwd: URL? = nil,
                         env: [String: String] = [:], check: Bool = true) async throws -> CommandOutput {
        let id = ctx.id
        let currentRedactor = withLock { redactor }
        let handler = onOutputLine
        let log = logEngine
        log.appendRaw(source: .installer, level: .info, stepID: id.rawValue,
                      line: "$ " + currentRedactor.redact(([executable] + arguments).joined(separator: " ")))
        let output: CommandOutput
        do {
            output = try await runner.run(executable: executable, arguments: arguments, workingDirectory: cwd,
                                          environment: env) { stream, line in
                let clean = currentRedactor.redact(line)
                log.appendRaw(source: .installer, stepID: id.rawValue, line: clean)
                ctx.record(clean)
                handler?(id, stream, clean)
            }
        } catch let error as ProcessRunnerError {
            let line: String
            switch error {
            case .executableNotFound(let name): line = "\(name): command not found"
            case .launchFailed(let reason): line = "\(executable): \(reason)"
            }
            log.appendRaw(source: .installer, level: .error, stepID: id.rawValue, line: line)
            ctx.record(line)
            if check { throw StepFailure(classify(ctx, exitCode: nil, extra: [])) }
            return CommandOutput(exitCode: 127, stdout: "", stderr: line)
        }
        if check, output.exitCode != 0 {
            throw StepFailure(classify(ctx, exitCode: output.exitCode, extra: []))
        }
        return output
    }

    /// Runs a `ServiceManager` call, turning its errors into a classified step failure.
    private func service(_ ctx: StepContext, _ body: () async throws -> Void) async throws {
        do {
            try await body()
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            let line = redact(Self.describe(error))
            logEngine.appendRaw(source: .installer, level: .error, stepID: ctx.id.rawValue, line: line)
            throw StepFailure(classify(ctx, exitCode: nil, extra: [line]))
        }
    }

    private func classify(_ ctx: StepContext, exitCode: Int32?, extra: [String]) -> ActionableError {
        ErrorClassifier.classify(stepID: ctx.id.title, exitCode: exitCode, lines: ctx.recentLines + extra)
    }

    private static func describe(_ error: Error) -> String {
        switch error {
        case ServiceManagerError.commandFailed(let command, let exitCode, let stderr):
            return "\(command) (Exit-Code \(exitCode)): \(stderr)"
        case ServiceManagerError.notInstalled(let label):
            return "\(label) ist nicht installiert"
        case ServiceManagerError.writeFailed(let path, let reason), ConfigStoreError.writeFailed(let path, let reason):
            return "\(path) konnte nicht geschrieben werden: \(reason)"
        case ConfigStoreError.invalidPlayerConfig(let reason):
            return "Ungültige Player-Konfiguration: \(reason)"
        default:
            return error.localizedDescription
        }
    }

    private static let cancelledError = ActionableError(
        title: "Installation abgebrochen", reason: "Der Schritt wurde vor seinem Ende abgebrochen.",
        suggestedFix: "Schritt wiederholen oder ab diesem Schritt fortsetzen.", relevantLines: [], canRetryStep: true)

    // MARK: helpers – step state

    private func note(_ ctx: StepContext, _ line: String) {
        let clean = redact(line)
        logEngine.appendCompact(source: .installer, level: .info, stepID: ctx.id.rawValue, message: clean)
        update(ctx.id) { $0.summaryLines.append(clean) }
    }

    private func warn(_ ctx: StepContext, _ line: String, error: ActionableError? = nil) {
        let clean = redact(line)
        ctx.markWarning(error.map(redact))
        logEngine.appendCompact(source: .installer, level: .warning, stepID: ctx.id.rawValue, message: clean)
        update(ctx.id) { $0.summaryLines.append(clean) }
    }

    private func finish(_ id: StepID, state: StepState, error: ActionableError?) {
        let error = error.map(redact)
        if let error {
            logEngine.appendCompact(source: .installer, level: .error, stepID: id.rawValue,
                                    message: "\(error.title): \(error.reason)")
        }
        update(id) {
            $0.state = state
            if $0.startedAt == nil { $0.startedAt = Date() }
            $0.endedAt = Date()
            $0.actionableError = error
        }
    }

    private func update(_ id: StepID, _ change: (inout StepProgress) -> Void) {
        let (snapshot, handler): (StepProgress?, (@Sendable (StepProgress) -> Void)?) = withLock {
            guard let index = stepStore.firstIndex(where: { $0.id == id }) else { return (nil, nil) }
            change(&stepStore[index])
            return (stepStore[index], stepUpdateHandler)
        }
        if let snapshot { handler?(snapshot) }
    }

    private func redact(_ text: String) -> String { withLock { redactor }.redact(text) }

    private func redact(_ error: ActionableError) -> ActionableError {
        let r = withLock { redactor }
        return ActionableError(title: r.redact(error.title), reason: r.redact(error.reason),
                               suggestedFix: r.redact(error.suggestedFix), relevantLines: error.relevantLines.map(r.redact),
                               canRetryStep: error.canRetryStep)
    }

    private func withLock<T>(_ body: () throws -> T) rethrows -> T {
        lock.lock(); defer { lock.unlock() }
        return try body()
    }

    // MARK: helpers – files & paths

    /// Request value (with `~` expanded) first, then `worker.env`, then the default `~/WallMedia`.
    private func resolvedMediaDir(_ request: InstallRequest, stored: WorkerEnvConfig?) -> URL {
        var candidate = request.mediaDir.trimmingCharacters(in: .whitespacesAndNewlines)
        if candidate.isEmpty { candidate = stored?.mediaDir.trimmingCharacters(in: .whitespaces) ?? "" }
        if candidate.isEmpty { return paths.mediaDirectory }
        if candidate == "~" { return paths.homeDirectory }
        if candidate.hasPrefix("~/") {
            return paths.homeDirectory.appendingPathComponent(String(candidate.dropFirst(2)), isDirectory: true)
        }
        return URL(fileURLWithPath: candidate, isDirectory: true)
    }

    /// True when the path is absolute after `~` expansion (`/…`, `~` or `~/…`); `URL(fileURLWithPath:)` would
    /// otherwise silently resolve a relative path against the app's working directory.
    static func isAbsoluteMediaDirInput(_ raw: String) -> Bool {
        raw.hasPrefix("/") || raw == "~" || raw.hasPrefix("~/")
    }

    /// Writes via `<target>.tmp` + `rename(2)`, so a running binary is never half-overwritten.
    private func writeExecutable(_ data: Data, to target: URL) throws {
        let fm = FileManager.default
        try fm.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
        let tmp = URL(fileURLWithPath: target.path + ".tmp")
        try? fm.removeItem(at: tmp)
        do {
            try data.write(to: tmp)
            try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: tmp.path)
            guard rename(tmp.path, target.path) == 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        } catch {
            try? fm.removeItem(at: tmp)
            throw StepFailure(title: "Datei konnte nicht installiert werden",
                              reason: "\(target.path): \(error.localizedDescription)",
                              fix: "Schreibrechte für \(target.deletingLastPathComponent().path) prüfen und Schritt wiederholen.")
        }
    }

    private func legacyLeftovers() -> [URL] {
        [paths.legacyPlayerBinURL, paths.legacyWorkerBinURL].filter {
            (try? FileManager.default.attributesOfItem(atPath: $0.path)) != nil
        }
    }

    static func legacyCleanupCommand(_ urls: [URL]) -> String {
        "sudo rm -f " + urls.map { shellQuoteIfNeeded($0.path) }.joined(separator: " ")
    }

    static func shellQuote(_ value: String) -> String {
        "'" + value.replacingOccurrences(of: "'", with: "'\\''") + "'"
    }

    private static func shellQuoteIfNeeded(_ value: String) -> String {
        let safe = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_@%+=:,./-")
        return value.unicodeScalars.allSatisfy(safe.contains) ? value : shellQuote(value)
    }

    /// A single-quoted JavaScript string literal.
    private static func jsString(_ value: String) -> String {
        "'" + value.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "'", with: "\\'") + "'"
    }
}

/// Per-step scratch state: recent output lines (for `ErrorClassifier`) and the warning flag.
private final class StepContext: @unchecked Sendable {
    let id: StepID
    private let lock = NSLock()
    private var lines: [String] = []
    private var warned = false
    private var firstWarningError: ActionableError?
    private static let limit = 200

    init(id: StepID) { self.id = id }

    func record(_ line: String) {
        lock.lock(); defer { lock.unlock() }
        lines.append(line)
        if lines.count > Self.limit { lines.removeFirst(lines.count - Self.limit) }
    }

    func markWarning(_ error: ActionableError?) {
        lock.lock(); defer { lock.unlock() }
        warned = true
        if firstWarningError == nil { firstWarningError = error }
    }

    var recentLines: [String] { lock.lock(); defer { lock.unlock() }; return lines }
    var hasWarning: Bool { lock.lock(); defer { lock.unlock() }; return warned }
    var warningError: ActionableError? { lock.lock(); defer { lock.unlock() }; return firstWarningError }
}

private struct StepFailure: Error {
    let error: ActionableError

    init(_ error: ActionableError) { self.error = error }

    init(title: String, reason: String, fix: String, lines: [String] = []) {
        error = ActionableError(title: title, reason: reason, suggestedFix: fix, relevantLines: lines, canRetryStep: true)
    }
}
