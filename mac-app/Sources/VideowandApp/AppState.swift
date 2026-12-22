import AppKit
import Foundation
import Observation
import WallControlCore

/// How the GUI process was started. Set by `main.swift` before `VideowandGUIApp.main()`; read once by `MenuBarController`.
@MainActor
enum LaunchConfiguration {
    static var startInMenuBar = false
    static var repoPathOverride: String?
}

/// The four content areas of the main window.
enum SidebarTab: String, CaseIterable, Identifiable, Sendable {
    case status, installer, logs, settings

    var id: String { rawValue }

    var title: String {
        switch self {
        case .status: return "Status"
        case .installer: return "Installation / Update"
        case .logs: return "Logs"
        case .settings: return "Einstellungen"
        }
    }

    var systemImage: String {
        switch self {
        case .status: return "gauge.with.dots.needle.33percent"
        case .installer: return "shippingbox"
        case .logs: return "text.alignleft"
        case .settings: return "gearshape"
        }
    }
}

/// A message the UI shows once (banner / popover row) until dismissed.
struct AppNotice: Identifiable, Equatable, Sendable {
    enum Kind: Sendable { case info, warning, error }

    let id = UUID()
    let kind: Kind
    let title: String
    let message: String
}

/// The editable device configuration (`worker.env` + `config.json`) shown in Einstellungen.
struct ConfigurationDraft: Equatable, Sendable {
    var serverURL: String
    var deviceToken: String
    var mediaDir: String
    var encoder: WorkerEncoder
    var rotations: [MonitorRotation]
    /// `config.json` `fps` (1...60, validated by `wall-player`).
    var fps: Int
}

extension ServerTestResult {
    var isSuccess: Bool {
        if case .connected = self { return true }
        return false
    }

    /// German one-liner for the UI.
    var displayText: String {
        switch self {
        case .connected(let count): return "Verbunden – Playlist mit \(count) Einträgen"
        case .unauthorized: return "Server lehnt das Geräte-Token ab (HTTP 401)"
        case .httpError(let status): return "Server antwortet mit HTTP \(status)"
        case .tlsError(let detail): return "TLS-/Zertifikatsfehler: \(detail)"
        case .unreachable(let detail): return "Server nicht erreichbar: \(detail)"
        case .invalidURL: return "Ungültige Server-URL (erwartet http:// oder https://)"
        }
    }
}

/// Single state store of the GUI (main window, menu bar popover). Owns every `WallControlCore` component of the
/// GUI process. All mutations happen on the main actor; Core callbacks (arbitrary threads) hop over first.
@MainActor
@Observable
final class AppState {
    // MARK: Core components

    @ObservationIgnored private(set) var paths: ControlPaths
    @ObservationIgnored let configStore: ConfigStore
    @ObservationIgnored let logEngine: LogEngine
    @ObservationIgnored let serviceManager: ServiceManager
    @ObservationIgnored let pipeline: InstallerPipeline
    @ObservationIgnored let prerequisiteChecker: PrerequisiteChecker
    @ObservationIgnored let connectionTester: ServerConnectionTester
    @ObservationIgnored private(set) var monitor: RuntimeStatusMonitor

    /// Every device token ever seen in this process. Re-applied to `LogEngine` and the monitor after each
    /// pipeline run, because the pipeline installs its own redactor into `LogEngine`.
    @ObservationIgnored private var redactor: SecretRedactor
    @ObservationIgnored private var knownSecrets: Set<String> = []
    @ObservationIgnored private var installTask: Task<Void, Never>?
    @ObservationIgnored private var logSyncTask: Task<Void, Never>?
    @ObservationIgnored private var forceLogResync = false
    @ObservationIgnored private var started = false
    /// `control-settings.json` exists but could not be read: never overwrite it with defaults.
    @ObservationIgnored private var controlSettingsUnreadable = false
    /// `configurationDraft` holds fallback defaults because `worker.env` / `config.json` could not be read.
    @ObservationIgnored private var configurationLoadFailed = false

    // MARK: Navigation & status

    var selectedTab: SidebarTab
    var snapshot: RuntimeSnapshot
    /// `false` until the first real poll arrived (`snapshot` is a placeholder before).
    private(set) var hasLiveSnapshot = false
    /// When the last real poll arrived (for "zuletzt aktualisiert vor …").
    private(set) var lastSnapshotAt: Date?
    private(set) var isForegroundActive = false
    /// Labels with a restart/stop in flight.
    private(set) var serviceActionsInProgress: Set<String> = []
    var notice: AppNotice?

    // MARK: Installer

    private(set) var steps: [StepProgress]
    private(set) var prerequisiteReport: PrerequisiteReport?
    private(set) var isInstalling = false
    private(set) var isCheckingPrerequisites = false
    private(set) var lastInstallOutcome: InstallOutcome?
    private(set) var appRestartRecommended = false
    /// Fields of the next install/update run; prefilled from `worker.env` / `config.json`, so an update never
    /// replaces the stored encoder or monitor rotations by omission.
    var installRequest: InstallRequest

    // MARK: Logs (mirrors of `LogEngine`, already redacted; raw is capped at `LogEngine.maxRawEntries`)

    private(set) var compactLogs: [LogEntry] = []
    private(set) var rawLogs: [LogEntry] = []

    // MARK: Settings

    private(set) var repoPath: String
    /// Edited in Einstellungen; written by `saveConfiguration()`.
    var configurationDraft: ConfigurationDraft
    /// What is currently on disk (to detect unsaved edits).
    private(set) var savedConfiguration: ConfigurationDraft
    private(set) var closeWindowMovesToMenuBar: Bool
    private(set) var launchAtLoginInMenuBar: Bool
    private(set) var isUpdatingAutostart = false
    /// Saved configuration differs from what the running services were started with.
    private(set) var settingsNeedServiceRestart = false

    // MARK: Connection test

    private(set) var isTestingConnection = false
    private(set) var connectionTestResult: ServerTestResult?

    // MARK: Progress bar (shared server setting)

    private(set) var progressBarSwitch = ProgressBarSwitchState()
    @ObservationIgnored private let progressBarClient = ProgressBarSettingClient()
    @ObservationIgnored private var progressBarTimeout: Task<Void, Never>?

    // MARK: - Init

    init(repoPathOverride: String?) {
        let fm = FileManager.default
        let basePaths = ControlPaths.live()
        let baseStore = ConfigStore(paths: basePaths)
        let storedEnv = try? baseStore.loadWorkerEnv()

        // The monitor reads the status files from the media directory the services actually use.
        var paths = basePaths
        if let media = Self.nonEmpty(storedEnv?.mediaDir), Self.expand(media) != basePaths.mediaDirectory.path {
            paths = ControlPaths.live(mediaDirectory: URL(fileURLWithPath: Self.expand(media), isDirectory: true))
        }
        self.paths = paths
        let configStore = ConfigStore(paths: paths)
        self.configStore = configStore

        var redactor = SecretRedactor()
        if let token = Self.nonEmpty(storedEnv?.deviceToken) {
            redactor = redactor.adding(secret: token)
            self.knownSecrets = [token]
        }
        self.redactor = redactor

        let runner = LiveProcessRunner()
        let logEngine = LogEngine(installerLogURL: paths.installerLogURL, redactor: redactor)
        let serviceManager = ServiceManager(paths: paths, runner: runner)
        let tester = ServerConnectionTester()
        let checker = PrerequisiteChecker(processRunner: runner)
        self.logEngine = logEngine
        self.serviceManager = serviceManager
        self.connectionTester = tester
        self.prerequisiteChecker = checker
        self.pipeline = InstallerPipeline(paths: paths, processRunner: runner, logEngine: logEngine,
                                          configStore: configStore, serviceManager: serviceManager,
                                          connectionTester: tester, prerequisiteChecker: checker)
        self.monitor = RuntimeStatusMonitor(paths: paths, serviceManager: serviceManager, logEngine: logEngine,
                                            redactor: redactor)
        self.steps = pipeline.steps
        self.snapshot = Self.placeholderSnapshot

        // control-settings.json
        var settings = ControlSettings()
        var startupNotice: AppNotice?
        var settingsUnreadable = false
        do {
            settings = try configStore.loadControlSettings()
        } catch {
            settingsUnreadable = true
            startupNotice = AppNotice(kind: .warning, title: "Einstellungen nicht lesbar",
                                      message: "\(paths.controlSettingsURL.path) konnte nicht gelesen werden "
                                          + "(\(error.localizedDescription)). Es gelten Standardwerte; die Datei wird nicht überschrieben.")
        }
        self.controlSettingsUnreadable = settingsUnreadable
        self.closeWindowMovesToMenuBar = settings.closeWindowMovesToMenuBar
        self.launchAtLoginInMenuBar = settings.launchAtLoginInMenuBar

        // Repo path: --repo (remembered) > stored > ~/Videowand (if present).
        var repo = Self.nonEmpty(settings.repoPath).map(Self.expand) ?? ""
        if let override = Self.nonEmpty(repoPathOverride).map(Self.expand) {
            if Self.isDirectory(override) {
                repo = override
                if settings.repoPath != override, !settingsUnreadable {
                    settings.repoPath = override
                    do { try configStore.saveControlSettings(settings) } catch {
                        startupNotice = AppNotice(kind: .warning, title: "Repo-Pfad nicht gespeichert",
                                                  message: error.localizedDescription)
                    }
                }
            } else {
                startupNotice = AppNotice(kind: .warning, title: "Repo-Ordner nicht gefunden",
                                          message: "--repo \(override) existiert nicht. Bitte in den Einstellungen korrigieren.")
            }
        }
        if repo.isEmpty {
            let fallback = paths.homeDirectory.appendingPathComponent("Videowand", isDirectory: true).path
            if Self.isDirectory(fallback) { repo = fallback }
        }
        self.repoPath = repo

        let request = InstallRequest.prefilled(repoURL: URL(fileURLWithPath: repo, isDirectory: true),
                                               configStore: configStore,
                                               enableMenuBarAutostart: settings.launchAtLoginInMenuBar)
        self.installRequest = request
        let draft = Self.loadDraft(configStore, fallbackMediaDir: paths.mediaDirectory.path)
        self.configurationDraft = draft.draft
        self.savedConfiguration = draft.draft
        self.configurationLoadFailed = draft.error != nil
        if let error = draft.error, startupNotice == nil { startupNotice = error }
        self.notice = startupNotice

        // Nothing installed yet (no launcher, no LaunchAgent) -> guided installation first.
        let installedMarkers = [
            paths.binDirectory.appendingPathComponent("wall-player"),
            paths.binDirectory.appendingPathComponent("wall-worker"),
            paths.launchAgentsDirectory.appendingPathComponent("\(ControlPaths.playerLabel).plist"),
            paths.launchAgentsDirectory.appendingPathComponent("\(ControlPaths.workerLabel).plist"),
        ]
        self.selectedTab = installedMarkers.contains { fm.fileExists(atPath: $0.path) } ? .status : .installer

        registerSecret(request.deviceToken)
    }

    // MARK: - Lifecycle

    /// Starts status polling and log mirroring. Called once by `MenuBarController` after launch.
    func start() {
        guard !started else { return }
        started = true
        wireMonitor(monitor)
        monitor.start()
        pipeline.onStepUpdate = { [weak self] _ in
            Task { @MainActor [weak self] in self?.reloadSteps() }
        }
        startLogSync()
        refreshStatusNow()
        if selectedTab == .installer { recheckPrerequisites() }
    }

    /// Stops background work (app termination). LaunchAgents keep running.
    func shutdown() {
        monitor.stop()
        monitor.onSnapshot = nil
        pipeline.onStepUpdate = nil
        logSyncTask?.cancel()
        installTask?.cancel()
    }

    /// `true` while the main window is visible or the popover is open (fast polling, preview image).
    func setForegroundActive(_ active: Bool) {
        guard active != isForegroundActive else { return }
        isForegroundActive = active
        monitor.setForegroundActive(active)
        if active {
            refreshStatusNow()
            Task { await self.syncLogs() }
        }
    }

    /// Traffic light of the menu bar icon: snapshot health, plus amber while installing and red after a
    /// failed installation or connection test (spec §8.3).
    var menuBarHealth: OverallHealth {
        if snapshot.overallHealth == .error { return .error }
        if let outcome = lastInstallOutcome, !outcome.overallSuccess, !isInstalling { return .error }
        if let result = connectionTestResult, !result.isSuccess { return .error }
        if isInstalling { return .warning }
        return snapshot.overallHealth
    }

    var workerConfiguredForLaunch: Bool {
        (try? configStore.loadWorkerEnv())?.isConfiguredForLaunch ?? false
    }

    var hasUnsavedConfiguration: Bool { configurationDraft != savedConfiguration }

    func dismissNotice() { notice = nil }

    // MARK: - Status & services

    func refreshStatusNow() {
        let monitor = self.monitor
        Task {
            let snapshot = await monitor.refreshOnce()
            self.apply(snapshot)
        }
    }

    func restartPlayer() {
        performServiceAction(label: ControlPaths.playerLabel, failureTitle: "Player-Neustart fehlgeschlagen") { manager in
            try await manager.restart(label: ControlPaths.playerLabel)
        }
    }

    /// Never starts a worker without server URL and device token (it would only crash-loop).
    func restartWorker() {
        let configured: Bool
        do {
            configured = try configStore.loadWorkerEnv().isConfiguredForLaunch
        } catch {
            notice = AppNotice(kind: .error, title: "Worker nicht gestartet",
                               message: "worker.env konnte nicht gelesen werden: \(redactor.redact(error.localizedDescription))")
            return
        }
        guard configured else {
            notice = AppNotice(kind: .error, title: "Worker nicht gestartet",
                               message: "Bitte zuerst Server-URL und Geräte-Token in den Einstellungen eintragen und speichern. "
                                   + "Ohne diese Angaben würde der Worker sofort wieder abstürzen.")
            return
        }
        performServiceAction(label: ControlPaths.workerLabel, failureTitle: "Worker-Neustart fehlgeschlagen") { manager in
            try await manager.restart(label: ControlPaths.workerLabel)
        }
    }

    func stopService(_ label: String) {
        performServiceAction(label: label, failureTitle: "Dienst konnte nicht gestoppt werden") { manager in
            try await manager.stop(label: label)
        }
    }

    /// Restarts the services after a configuration change (worker only when configured).
    func restartServicesAfterSettingsChange() {
        settingsNeedServiceRestart = false
        if snapshot.playerService.runState != .notInstalled { restartPlayer() }
        if snapshot.workerService.runState != .notInstalled { restartWorker() }
    }

    private func performServiceAction(label: String, failureTitle: String,
                                      _ action: @escaping @Sendable (ServiceManager) async throws -> Void) {
        guard !serviceActionsInProgress.contains(label) else { return }
        serviceActionsInProgress.insert(label)
        let manager = serviceManager
        Task {
            do {
                try await action(manager)
            } catch {
                self.notice = AppNotice(kind: .error, title: failureTitle, message: self.describe(error))
            }
            self.serviceActionsInProgress.remove(label)
            self.refreshStatusNow()
        }
    }

    // MARK: - Installer

    func recheckPrerequisites() {
        guard !isCheckingPrerequisites else { return }
        isCheckingPrerequisites = true
        let checker = prerequisiteChecker
        Task {
            let report = await checker.checkAll()
            self.prerequisiteReport = report
            self.isCheckingPrerequisites = false
        }
    }

    func runInstallation() {
        startPipeline(resumeFrom: nil)
    }

    func resumeInstallation(from step: StepID) {
        startPipeline(resumeFrom: step)
    }

    /// Cancels the running step (child processes get SIGTERM); finished steps keep their state.
    func cancelInstallation() {
        installTask?.cancel()
    }

    /// Reloads the installer fields from disk (e.g. after the configuration was saved elsewhere).
    func reloadInstallRequest() {
        let current = installRequest
        var fresh = InstallRequest.prefilled(repoURL: URL(fileURLWithPath: repoPath, isDirectory: true),
                                             configStore: configStore)
        fresh.runGitPull = current.runGitPull
        fresh.forcePnpmInstall = current.forcePnpmInstall
        fresh.skipConnectionTest = current.skipConnectionTest
        fresh.requireNDI = current.requireNDI
        fresh.enableMenuBarAutostart = current.enableMenuBarAutostart
        installRequest = fresh
        registerSecret(fresh.deviceToken)
    }

    private func startPipeline(resumeFrom step: StepID?) {
        guard !isInstalling else { return }
        guard !repoPath.isEmpty, Self.isDirectory(repoPath) else {
            notice = AppNotice(kind: .error, title: "Repo-Ordner fehlt",
                               message: "Bitte in den Einstellungen den Pfad zum Videowand-Repo angeben.")
            return
        }
        var request = installRequest
        request.repoURL = URL(fileURLWithPath: repoPath, isDirectory: true)
        request.serverURL = request.serverURL.trimmingCharacters(in: .whitespacesAndNewlines)
        request.deviceToken = request.deviceToken.trimmingCharacters(in: .whitespacesAndNewlines)
        request.mediaDir = request.mediaDir.trimmingCharacters(in: .whitespacesAndNewlines)
        installRequest = request
        // Secrets first: nothing is logged before the token is masked.
        registerSecret(request.deviceToken)

        isInstalling = true
        lastInstallOutcome = nil
        selectedTab = .installer
        let pipeline = self.pipeline
        installTask = Task {
            let outcome: InstallOutcome
            if let step {
                outcome = await pipeline.resume(from: step, request: request)
            } else {
                outcome = await pipeline.run(request: request)
            }
            self.finishInstallation(outcome)
        }
    }

    private func finishInstallation(_ outcome: InstallOutcome) {
        installTask = nil
        isInstalling = false
        lastInstallOutcome = outcome
        if outcome.appRestartRecommended { appRestartRecommended = true }
        reloadSteps()
        // The pipeline replaced LogEngine's redactor with its own; restore the cumulative one.
        applyRedactor()
        if outcome.overallSuccess {
            reloadInstallRequest()
            reloadConfigurationFromDisk()
            // The pipeline wrote the autostart LaunchAgent; remember the choice like the Settings toggle does.
            if installRequest.enableMenuBarAutostart, !launchAtLoginInMenuBar,
               updateControlSettings({ $0.launchAtLoginInMenuBar = true }) {
                launchAtLoginInMenuBar = true
            }
            settingsNeedServiceRestart = false
            connectionTestResult = nil
        } else if let configStep = steps.first(where: { $0.id == .configuration }),
                  configStep.state == .succeeded || configStep.state == .warning,
                  !hasUnsavedConfiguration {
            // Step 2 persisted config before a later step failed: refresh Settings without wiping installRequest.
            reloadConfigurationFromDisk()
        }
        refreshStatusNow()
        recheckPrerequisites()
    }

    private func reloadSteps() {
        steps = pipeline.steps
    }

    // MARK: - Configuration

    /// Writes `configurationDraft` (or `draft`) to `worker.env` / `config.json`: load, change, save, so unknown
    /// keys, `WALL_ENCODER` and `rotations` are only changed when the draft changes them. Returns `false` on error.
    @discardableResult
    func saveConfiguration(_ draft: ConfigurationDraft? = nil) -> Bool {
        // Never write a draft that was built from fallback defaults: reload (the file may be fixed by now) instead.
        if configurationLoadFailed {
            reloadConfigurationFromDisk()
            if !configurationLoadFailed {
                notice = AppNotice(kind: .warning, title: "Konfiguration neu geladen",
                                   message: "Die Dateien sind wieder lesbar. Bitte die Werte prüfen und erneut speichern.")
            }
            return false
        }
        var draft = draft ?? configurationDraft
        draft.serverURL = draft.serverURL.trimmingCharacters(in: .whitespacesAndNewlines)
        draft.deviceToken = draft.deviceToken.trimmingCharacters(in: .whitespacesAndNewlines)
        draft.mediaDir = draft.mediaDir.trimmingCharacters(in: .whitespacesAndNewlines)
        registerSecret(draft.deviceToken)

        do {
            let originalEnv = try configStore.loadWorkerEnv()
            let originalPlayer = try configStore.loadPlayerConfig()
            var env = originalEnv
            var player = originalPlayer
            env.serverUrl = draft.serverURL
            env.deviceToken = draft.deviceToken
            env.encoder = draft.encoder
            if !draft.mediaDir.isEmpty {
                env.mediaDir = Self.expand(draft.mediaDir)
                player.mediaDir = Self.expand(draft.mediaDir)
            }
            player.rotations = draft.rotations
            player.fps = min(max(draft.fps, 1), 60)
            if env != originalEnv { try configStore.saveWorkerEnv(env) }
            if player != originalPlayer { try configStore.savePlayerConfig(player) }
            let changed = env != originalEnv || player != originalPlayer
            if changed, snapshot.playerService.runState != .notInstalled || snapshot.workerService.runState != .notInstalled {
                settingsNeedServiceRestart = true
            }
        } catch {
            notice = AppNotice(kind: .error, title: "Konfiguration nicht gespeichert", message: describe(error))
            return false
        }
        reloadConfigurationFromDisk()
        reloadInstallRequest()
        connectionTestResult = nil
        notice = AppNotice(kind: .info, title: "Konfiguration gespeichert",
                           message: settingsNeedServiceRestart ? "Dienste neu starten, damit die Änderungen wirken." : "")
        return true
    }

    func discardConfigurationChanges() {
        configurationDraft = savedConfiguration
    }

    /// Tests the URL/token of the Einstellungen draft.
    func testServerConnection() {
        testServerConnection(serverURL: configurationDraft.serverURL, token: configurationDraft.deviceToken)
    }

    /// Tests explicit values (e.g. the installer form). The token is registered for redaction before anything runs.
    func testServerConnection(serverURL: String, token: String) {
        guard !isTestingConnection else { return }
        let url = serverURL.trimmingCharacters(in: .whitespacesAndNewlines)
        let token = token.trimmingCharacters(in: .whitespacesAndNewlines)
        registerSecret(token)
        isTestingConnection = true
        connectionTestResult = nil
        let tester = connectionTester
        Task {
            let result = await tester.test(serverURL: url, token: token)
            self.connectionTestResult = result
            self.isTestingConnection = false
            self.logEngine.appendCompact(source: .system, level: result.isSuccess ? .info : .error,
                                         message: "Verbindungstest: \(result.displayText)")
        }
    }

    /// Validates and remembers the repo path. Returns `false` (with a notice) when the folder does not exist.
    @discardableResult
    func setRepoPath(_ path: String) -> Bool {
        let expanded = Self.expand(path.trimmingCharacters(in: .whitespacesAndNewlines))
        guard !expanded.isEmpty, Self.isDirectory(expanded) else {
            notice = AppNotice(kind: .error, title: "Repo-Ordner nicht gefunden", message: expanded)
            return false
        }
        guard updateControlSettings({ $0.repoPath = expanded }) else { return false }
        repoPath = expanded
        installRequest.repoURL = URL(fileURLWithPath: expanded, isDirectory: true)
        return true
    }

    func setCloseWindowMovesToMenuBar(_ enabled: Bool) {
        guard updateControlSettings({ $0.closeWindowMovesToMenuBar = enabled }) else { return }
        closeWindowMovesToMenuBar = enabled
    }

    /// Adds/removes the `de.hochschule.wall-control` LaunchAgent (`--menubar`) and remembers the choice.
    func setLaunchInMenuBarAtLogin(_ enabled: Bool) {
        guard !isUpdatingAutostart else { return }
        isUpdatingAutostart = true
        let manager = serviceManager
        Task {
            do {
                try await manager.setMenuBarAutostart(enabled: enabled)
                if self.updateControlSettings({ $0.launchAtLoginInMenuBar = enabled }) {
                    self.launchAtLoginInMenuBar = enabled
                    self.installRequest.enableMenuBarAutostart = enabled
                }
            } catch {
                self.notice = AppNotice(kind: .error, title: "Autostart nicht geändert", message: self.describe(error))
            }
            self.isUpdatingAutostart = false
        }
    }

    // MARK: - Diagnostics & Finder

    func copyDiagnosticsToClipboard() {
        let report = logEngine.diagnosticReport(systemHeader: diagnosticHeader())
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        pasteboard.setString(report, forType: .string)
        notice = AppNotice(kind: .info, title: "Diagnose kopiert",
                           message: "Systeminfos und Detail-Log (Token-redigiert) liegen in der Zwischenablage.")
    }

    /// Reveals the log file of `source` (`nil`/`.installer`/`.system`: `wall-installer.log`) in Finder.
    func openLogsInFinder(_ source: LogSource? = nil) {
        let url: URL
        switch source {
        case .player: url = paths.playerLogURL
        case .worker: url = paths.workerLogURL
        case .installer, .system, .none: url = paths.installerLogURL
        }
        if FileManager.default.fileExists(atPath: url.path) {
            NSWorkspace.shared.activateFileViewerSelecting([url])
        } else {
            NSWorkspace.shared.open(paths.logsDirectory)
        }
    }

    /// Starts the freshly built `Videowand.app` and quits this (outdated) instance.
    func relaunchUpdatedApp() {
        guard !isInstalling else {
            notice = AppNotice(kind: .warning, title: "Neustart nicht möglich",
                               message: "Während der Installation kann die App nicht neu gestartet werden. Bitte warten, bis die Installation abgeschlossen ist.")
            return
        }
        let inMenuBar = NSApp.activationPolicy() == .accessory
        if let error = AppRelauncher.relaunch(fallbackBundleURL: paths.controlAppBundleURL, inMenuBar: inMenuBar) {
            notice = AppNotice(kind: .error, title: "Neustart fehlgeschlagen", message: error)
        }
    }

    private func diagnosticHeader() -> String {
        let info = Bundle.main.infoDictionary
        let version = info?["CFBundleShortVersionString"] as? String ?? "dev"
        let build = info?["CFBundleVersion"] as? String ?? "-"
        let report = prerequisiteReport
        let os = report?.macOSVersion ?? ProcessInfo.processInfo.operatingSystemVersionString
        var lines = [
            "App: Videowand \(version) (\(build))",
            "macOS: \(os)",
            "Architektur: \(report?.architecture ?? "unbekannt")",
            "NDI SDK: \(report.map { $0.ndiSDKPath ?? "nicht gefunden" } ?? "nicht geprüft")",
            "Node: \(report?.nodeVersion ?? "unbekannt") · pnpm: \(report?.pnpmVersion ?? "unbekannt")",
            "Player-Dienst: \(snapshot.playerService.detail)",
            "Worker-Dienst: \(snapshot.workerService.detail)",
            "Gesamtstatus: \(snapshot.overallHealth.rawValue) – \(snapshot.statusSummary)",
            "Repo: \(repoPath.isEmpty ? "unbekannt" : repoPath)",
            "Medienordner: \(paths.mediaDirectory.path)",
        ]
        if let player = snapshot.player {
            lines.append("Player-Sink: \(player.sinkKind.rawValue) · aktuelle Datei: \(player.currentFile ?? "–")")
        }
        if let worker = snapshot.worker {
            lines.append("Server erreichbar: \(worker.serverReachable ? "ja" : "nein")"
                + (worker.lastServerError.map { " · letzter Fehler: \($0)" } ?? ""))
        }
        return lines.joined(separator: "\n")
    }

    // MARK: - Snapshot & logs

    private func wireMonitor(_ monitor: RuntimeStatusMonitor) {
        monitor.onSnapshot = { [weak self] snapshot in
            Task { @MainActor [weak self] in self?.apply(snapshot) }
        }
    }

    var isProgressBarOn: Bool { progressBarSwitch.isOn(reported: snapshot.progressBarEnabled) }

    func setProgressBarEnabled(_ enabled: Bool) {
        guard !progressBarSwitch.isSending else { return }
        let url = savedConfiguration.serverURL
        let token = savedConfiguration.deviceToken
        registerSecret(token)
        progressBarSwitch.begin(enabled)
        progressBarTimeout?.cancel()
        progressBarTimeout = Task {
            try? await Task.sleep(for: .seconds(ProgressBarSwitchState.confirmationTimeout))
            if !Task.isCancelled { self.progressBarSwitch.expire() }
        }
        let client = progressBarClient
        Task {
            switch await client.setEnabled(enabled, serverURL: url, token: token) {
            case .success:
                self.progressBarSwitch.succeed()
                self.refreshStatusNow()
            case .failure(let error):
                self.progressBarSwitch.fail(self.redactor.redact(error.message))
            }
        }
    }

    private func apply(_ snapshot: RuntimeSnapshot) {
        progressBarSwitch.reconcile(reported: snapshot.progressBarEnabled)
        hasLiveSnapshot = true
        lastSnapshotAt = Date()
        if snapshot != self.snapshot { self.snapshot = snapshot }
    }

    private func startLogSync() {
        logSyncTask?.cancel()
        logSyncTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                await self.syncLogs()
                let fast = self.isInstalling || self.isForegroundActive
                try? await Task.sleep(nanoseconds: fast ? 500_000_000 : 25_000_000_000)
            }
        }
    }

    /// Copies the buffers off the main actor and publishes them only when something changed.
    func syncLogs() async {
        let engine = logEngine
        let force = forceLogResync
        forceLogResync = false
        let (compact, raw) = await Task.detached(priority: .utility) {
            (engine.compactEntries(), engine.rawEntries())
        }.value
        if force || compact.count != compactLogs.count || compact.last?.id != compactLogs.last?.id {
            compactLogs = compact
        }
        if force || raw.count != rawLogs.count || raw.last?.id != rawLogs.last?.id {
            rawLogs = raw
        }
    }

    // MARK: - Secrets

    /// Masks `token` everywhere (log buffers, installer log, tailed player/worker logs) from now on.
    func registerSecret(_ token: String) {
        let trimmed = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, knownSecrets.insert(trimmed).inserted else { return }
        redactor = redactor.adding(secret: trimmed)
        applyRedactor()
    }

    private func applyRedactor() {
        logEngine.updateRedactor(redactor)
        monitor.updateRedactor(redactor)
        // Entries were re-redacted under the same ids: publish them again.
        forceLogResync = true
    }

    // MARK: - Helpers

    private func reloadConfigurationFromDisk() {
        let loaded = Self.loadDraft(configStore, fallbackMediaDir: paths.mediaDirectory.path)
        configurationLoadFailed = loaded.error != nil
        if let error = loaded.error { notice = error; return }
        savedConfiguration = loaded.draft
        configurationDraft = loaded.draft
        registerSecret(loaded.draft.deviceToken)
        rebuildMonitorIfMediaDirChanged(loaded.draft.mediaDir)
    }

    /// The status files live in the media directory; follow a changed `WALL_MEDIA_DIR`.
    private func rebuildMonitorIfMediaDirChanged(_ mediaDir: String) {
        guard !mediaDir.isEmpty else { return }
        let expanded = Self.expand(mediaDir)
        guard expanded != paths.mediaDirectory.path else { return }
        let newPaths = ControlPaths.live(mediaDirectory: URL(fileURLWithPath: expanded, isDirectory: true))
        let old = monitor
        old.stop()
        old.onSnapshot = nil
        paths = newPaths
        let fresh = RuntimeStatusMonitor(paths: newPaths, serviceManager: serviceManager, logEngine: logEngine,
                                         redactor: redactor)
        fresh.setForegroundActive(isForegroundActive)
        monitor = fresh
        if started {
            wireMonitor(fresh)
            fresh.start()
            refreshStatusNow()
        }
    }

    /// Load, mutate, save `control-settings.json`. Refuses to overwrite a file that could not be read.
    private func updateControlSettings(_ mutate: (inout ControlSettings) -> Void) -> Bool {
        do {
            var settings = try configStore.loadControlSettings()
            mutate(&settings)
            try configStore.saveControlSettings(settings)
            controlSettingsUnreadable = false
            return true
        } catch {
            notice = AppNotice(kind: .error, title: "Einstellung nicht gespeichert", message: describe(error))
            return false
        }
    }

    private func describe(_ error: Error) -> String {
        let text: String
        switch error {
        case ServiceManagerError.commandFailed(let command, let exitCode, let stderr):
            text = "\(command) (Exit-Code \(exitCode)): \(stderr)"
        case ServiceManagerError.notInstalled(let label):
            text = "\(label) ist nicht installiert. Bitte zuerst die Installation ausführen."
        case ServiceManagerError.writeFailed(let path, let reason), ConfigStoreError.writeFailed(let path, let reason):
            text = "\(path) konnte nicht geschrieben werden: \(reason)"
        case ConfigStoreError.invalidPlayerConfig(let reason):
            text = "config.json ist ungültig: \(reason)"
        default:
            text = error.localizedDescription
        }
        return redactor.redact(text)
    }

    private static func loadDraft(_ store: ConfigStore, fallbackMediaDir: String) -> (draft: ConfigurationDraft, error: AppNotice?) {
        do {
            let env = try store.loadWorkerEnv()
            let player = try store.loadPlayerConfig()
            return (ConfigurationDraft(serverURL: env.serverUrl, deviceToken: env.deviceToken,
                                       mediaDir: env.mediaDir.isEmpty ? player.mediaDir : env.mediaDir,
                                       encoder: env.encoder, rotations: player.rotations, fps: player.fps), nil)
        } catch {
            let draft = ConfigurationDraft(serverURL: "", deviceToken: "", mediaDir: fallbackMediaDir,
                                           encoder: .videotoolbox, rotations: [.cw, .cw, .cw], fps: 30)
            return (draft, AppNotice(kind: .error, title: "Konfiguration nicht lesbar",
                                     message: "worker.env oder config.json konnte nicht gelesen werden (\(error.localizedDescription)). "
                                         + "Speichern ist blockiert, bis die Datei repariert ist."))
        }
    }

    private static let placeholderSnapshot = RuntimeSnapshot(
        playerService: ServiceState(label: ControlPaths.playerLabel, runState: .unknown, detail: "wird geprüft …"),
        workerService: ServiceState(label: ControlPaths.workerLabel, runState: .unknown, detail: "wird geprüft …"),
        player: nil, worker: nil, playlistCount: 0, playlistRevision: 0, mediaUsedBytes: 0, diskFreeBytes: 0,
        previewImageData: nil, previewModifiedAt: nil, overallHealth: .warning, statusSummary: "Status wird geladen …")

    private static func nonEmpty(_ value: String?) -> String? {
        guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else { return nil }
        return trimmed
    }

    private static func expand(_ path: String) -> String {
        (path as NSString).expandingTildeInPath
    }

    private static func isDirectory(_ path: String) -> Bool {
        var isDir: ObjCBool = false
        return FileManager.default.fileExists(atPath: path, isDirectory: &isDir) && isDir.boolValue
    }
}
