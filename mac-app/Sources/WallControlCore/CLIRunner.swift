import Foundation

/// Terminal access of the headless runner. A test double replaces it; `LiveConsoleIO` talks to the real TTY.
public protocol ConsoleIO: Sendable {
    /// `true` only when the user can actually answer prompts. Never block on input otherwise.
    var isInteractiveTTY: Bool { get }
    func writeStdout(_ text: String)
    func writeStderr(_ text: String)
    /// Asks one question. `silent` turns terminal echo off (tokens). `nil` means end of input.
    func readLine(prompt: String, silent: Bool) -> String?
}

/// stdout/stderr through `write(2)`; prompts go to stderr so redirecting stdout never hides them.
public struct LiveConsoleIO: ConsoleIO {
    public init() {}

    /// stdin and stderr are both terminals (stdout may be redirected).
    public var isInteractiveTTY: Bool { isatty(STDIN_FILENO) != 0 && isatty(STDERR_FILENO) != 0 }

    public func writeStdout(_ text: String) { Self.write(text, to: STDOUT_FILENO) }
    public func writeStderr(_ text: String) { Self.write(text, to: STDERR_FILENO) }

    public func readLine(prompt: String, silent: Bool) -> String? {
        writeStderr(prompt)
        guard silent else { return Swift.readLine() }
        var original = termios()
        // Without a way to switch echo off, a secret must not be read at all.
        guard tcgetattr(STDIN_FILENO, &original) == 0 else { return nil }
        var muted = original
        muted.c_lflag &= ~tcflag_t(ECHO)
        guard tcsetattr(STDIN_FILENO, TCSAFLUSH, &muted) == 0 else { return nil }
        defer {
            tcsetattr(STDIN_FILENO, TCSAFLUSH, &original)
            writeStderr("\n")
        }
        return Swift.readLine()
    }

    private static func write(_ text: String, to descriptor: Int32) {
        let bytes = Array(text.utf8)
        bytes.withUnsafeBufferPointer { buffer in
            guard let base = buffer.baseAddress else { return }
            var offset = 0
            while offset < buffer.count {
                let written = Foundation.write(descriptor, base + offset, buffer.count - offset)
                if written < 0 {
                    if errno == EINTR { continue }
                    return
                }
                offset += written
            }
        }
    }
}

/// Prints compact step progress (and, with `verbose`, raw tool output). Everything passes through the
/// redactor first; a token learned later (typed at a prompt) is added before anything else is printed.
private final class CLIReporter: @unchecked Sendable {
    private let console: ConsoleIO
    private let lock = NSLock()
    private var redactor: SecretRedactor
    private var announced: Set<StepID> = []
    private var finished: Set<StepID> = []
    private var printedSummaryLines: [StepID: Int] = [:]

    init(console: ConsoleIO, redactor: SecretRedactor) {
        self.console = console
        self.redactor = redactor
    }

    var currentRedactor: SecretRedactor { lock.lock(); defer { lock.unlock() }; return redactor }

    func add(secret: String) -> SecretRedactor {
        lock.lock(); defer { lock.unlock() }
        redactor = redactor.adding(secret: secret)
        return redactor
    }

    func out(_ text: String) { emit(text, toStderr: false) }
    func err(_ text: String) { emit(text, toStderr: true) }

    func rawLine(_ line: String) { out("      │ \(line)") }

    func stepUpdate(_ step: StepProgress) {
        guard step.state != .pending else { return }
        lock.lock(); defer { lock.unlock() }
        if announced.insert(step.id).inserted {
            write("[\(step.number)/7] \(step.title)", toStderr: false)
        }
        let seen = printedSummaryLines[step.id] ?? 0
        for line in step.summaryLines.dropFirst(seen) { write("      · \(line)", toStderr: false) }
        printedSummaryLines[step.id] = step.summaryLines.count

        guard step.state != .running, finished.insert(step.id).inserted else { return }
        switch step.state {
        case .succeeded: write("      ✓ erledigt", toStderr: false)
        case .warning: write("      ⚠ mit Warnung abgeschlossen", toStderr: false)
        case .skipped: write("      – übersprungen", toStderr: false)
        case .failed:
            write("      ✗ Schritt \(step.number)/7 fehlgeschlagen", toStderr: true)
            if let error = step.actionableError {
                write("        \(error.title)", toStderr: true)
                write("        \(error.reason)", toStderr: true)
                write("        Lösung: \(error.suggestedFix)", toStderr: true)
                for line in error.relevantLines { write("        │ \(line)", toStderr: true) }
            }
        case .pending, .running: break
        }
    }

    private func emit(_ text: String, toStderr: Bool) {
        lock.lock(); defer { lock.unlock() }
        write(text, toStderr: toStderr)
    }

    /// Lock held.
    private func write(_ text: String, toStderr: Bool) {
        let line = redactor.redact(text) + "\n"
        if toStderr { console.writeStderr(line) } else { console.writeStdout(line) }
    }
}

/// Headless `VideowandApp --cli`: the same `PrerequisiteChecker` / `InstallerPipeline` engine as the GUI, no AppKit.
///
/// Exit codes: `0` success (also with warnings, e.g. NDI SDK missing), `1` technical failure, `2` manual prerequisite
/// missing (Homebrew, or the NDI SDK with `--require-ndi`), `64` bad usage (no repo path known).
/// `options.binDir` is not read here: it is applied when the caller builds `ControlPaths`.
public final class CLIRunner: Sendable {
    public static let exitSuccess: Int32 = 0
    public static let exitFailure: Int32 = 1
    public static let exitMissingPrerequisite: Int32 = 2
    public static let exitUsage: Int32 = 64

    private let paths: ControlPaths
    private let pipeline: InstallerPipeline
    private let checker: PrerequisiteChecker
    private let configStore: ConfigStore
    private let logEngine: LogEngine
    private let console: ConsoleIO

    public init(paths: ControlPaths, pipeline: InstallerPipeline, checker: PrerequisiteChecker,
                configStore: ConfigStore, logEngine: LogEngine, console: ConsoleIO) {
        self.paths = paths
        self.pipeline = pipeline
        self.checker = checker
        self.configStore = configStore
        self.logEngine = logEngine
        self.console = console
    }

    public func run(options: CLIOptions) async -> Int32 {
        // Secrets first: nothing is printed or logged before the known tokens are masked.
        let stored = try? configStore.loadWorkerEnv()
        let reporter = CLIReporter(console: console, redactor: SecretRedactor(
            secrets: [options.deviceToken, stored?.deviceToken].compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }))
        logEngine.updateRedactor(reporter.currentRedactor)
        reporter.out("Videowand Installation/Update – Detail-Log: \(paths.installerLogURL.path)")

        let repoURL: URL
        switch resolveRepo(options, reporter) {
        case .success(let url): repoURL = url
        case .failure(let exit): return exit.code
        }

        // Look before asking: no point in prompting for a token while Homebrew is missing.
        let report = await checker.checkAll()
        let homebrewMissing = report.homebrewPath == nil
        let ndiRequiredButMissing = options.requireNDI && report.ndiSDKPath == nil
        let blocked = homebrewMissing || ndiRequiredButMissing

        // Start from what is stored so wall calibration (encoder, monitor rotations) survives an update;
        // only values the caller explicitly supplied replace it.
        var request = InstallRequest.prefilled(repoURL: repoURL, configStore: configStore,
                                               skipConnectionTest: options.skipConnectionTest,
                                               requireNDI: options.requireNDI)
        if let serverURL = options.serverURL { request.serverURL = serverURL }
        if let token = options.deviceToken { request.deviceToken = token }
        if let mediaDir = options.mediaDir { request.mediaDir = mediaDir }

        if !blocked { completeConfiguration(&request, options: options, reporter: reporter) }

        pipeline.onStepUpdate = { reporter.stepUpdate($0) }
        if options.verbose {
            pipeline.onOutputLine = { _, _, line in reporter.rawLine(line) }
        }
        let outcome = await pipeline.run(request: request)
        pipeline.onStepUpdate = nil
        pipeline.onOutputLine = nil

        return finish(outcome, homebrewMissing: homebrewMissing || outcome.homebrewInstallCommand != nil,
                      ndiRequiredButMissing: ndiRequiredButMissing, reporter: reporter)
    }

    // MARK: repo

    private struct EarlyExit: Error { let code: Int32 }

    /// `--repo` wins and is remembered; otherwise the stored path is used.
    private func resolveRepo(_ options: CLIOptions, _ reporter: CLIReporter) -> Result<URL, EarlyExit> {
        var settings = (try? configStore.loadControlSettings()) ?? ControlSettings()
        guard let raw = Self.nonEmpty(options.repoPath) ?? Self.nonEmpty(settings.repoPath) else {
            reporter.err("Fehler: Kein Repo-Pfad bekannt. Einmalig mit --repo <pfad> angeben.")
            return .failure(EarlyExit(code: Self.exitUsage))
        }
        let url = URL(fileURLWithPath: (raw as NSString).expandingTildeInPath, isDirectory: true)
        var isDirectory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: url.path, isDirectory: &isDirectory), isDirectory.boolValue else {
            reporter.err("Fehler: Repo-Ordner nicht gefunden: \(url.path)")
            return .failure(EarlyExit(code: Self.exitFailure))
        }
        if options.repoPath != nil, settings.repoPath != url.path {
            settings.repoPath = url.path
            do { try configStore.saveControlSettings(settings) } catch {
                reporter.err("Warnung: Repo-Pfad konnte nicht gespeichert werden: \(error.localizedDescription)")
            }
        }
        return .success(url)
    }

    // MARK: configuration

    /// Asks (only on an interactive terminal, never with `--non-interactive`) for a missing URL and token.
    /// Anything still missing afterwards leaves the worker unconfigured, exactly like a plain update.
    private func completeConfiguration(_ request: inout InstallRequest, options: CLIOptions, reporter: CLIReporter) {
        let canPrompt = !options.nonInteractive && console.isInteractiveTTY
        if canPrompt, !Self.isUsableServerURL(request.serverURL),
           let answer = Self.nonEmpty(console.readLine(prompt: "Server-URL (z. B. https://wall.hochschule.de): ", silent: false)) {
            request.serverURL = answer
        }
        if canPrompt, !Self.isUsableToken(request.deviceToken),
           let answer = Self.nonEmpty(console.readLine(prompt: "Geräte-Token (Eingabe bleibt verdeckt): ", silent: true)) {
            // Registered before the next line of output or log.
            logEngine.updateRedactor(reporter.add(secret: answer))
            request.deviceToken = answer
        }
        if !Self.isUsableServerURL(request.serverURL) || !Self.isUsableToken(request.deviceToken) {
            reporter.out("Hinweis: Server-URL und/oder Geräte-Token fehlen – der Worker bleibt unkonfiguriert. "
                + "Nachholen mit --server-url/--device-token oder WALL_SERVER_URL/WALL_DEVICE_TOKEN.")
        }
    }

    // Same placeholder rules as `worker.env` (`WorkerEnvConfig.isConfiguredForLaunch`).
    private static func isUsableServerURL(_ url: String) -> Bool {
        WorkerEnvConfig(serverUrl: url, deviceToken: "token", mediaDir: "").isConfiguredForLaunch
    }

    private static func isUsableToken(_ token: String) -> Bool {
        WorkerEnvConfig(serverUrl: "https://wall.invalid", deviceToken: token, mediaDir: "").isConfiguredForLaunch
    }

    private static func nonEmpty(_ value: String?) -> String? {
        guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else { return nil }
        return trimmed
    }

    // MARK: result

    private func finish(_ outcome: InstallOutcome, homebrewMissing: Bool, ndiRequiredButMissing: Bool,
                        reporter: CLIReporter) -> Int32 {
        if let command = outcome.legacyCleanupCommand {
            reporter.out("Alte Installation entdeckt – Aufräumen im Terminal:\n  \(command)")
        }
        if outcome.appRestartRecommended {
            reporter.out("Die Kontroll-App wurde neu gebaut – bitte neu starten, um die neue Version zu nutzen.")
        }
        if outcome.overallSuccess {
            reporter.out(outcome.hasWarnings ? "Fertig, mit Warnungen (siehe oben)." : "Fertig.")
            return Self.exitSuccess
        }

        let code = (homebrewMissing || ndiRequiredButMissing) ? Self.exitMissingPrerequisite : Self.exitFailure
        if code == Self.exitMissingPrerequisite {
            reporter.err("Eine manuelle Voraussetzung fehlt. Bitte beheben und den Aufruf wiederholen.")
            if homebrewMissing {
                reporter.err("Homebrew installieren (im Terminal ausführen, fragt ggf. nach dem Admin-Passwort):\n  "
                    + InstallerPipeline.homebrewInstallCommand)
            }
            if ndiRequiredButMissing {
                reporter.err("NDI SDK for Apple installieren: \(InstallerPipeline.ndiDownloadURL)")
            }
        } else {
            reporter.err("Installation fehlgeschlagen.")
        }
        reporter.err("Details: \(paths.installerLogURL.path)")
        return code
    }
}
