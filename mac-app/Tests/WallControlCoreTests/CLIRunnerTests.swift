import XCTest
@testable import WallControlCore

private final class FakeConsole: ConsoleIO, @unchecked Sendable {
    struct Prompt: Equatable {
        let prompt: String
        let silent: Bool
    }

    let isInteractiveTTY: Bool
    private let lock = NSLock()
    private var answers: [String?]
    private var out = ""
    private var err = ""
    private var asked: [Prompt] = []

    init(interactive: Bool, answers: [String?] = []) {
        self.isInteractiveTTY = interactive
        self.answers = answers
    }

    var stdout: String { lock.lock(); defer { lock.unlock() }; return out }
    var stderr: String { lock.lock(); defer { lock.unlock() }; return err }
    var prompts: [Prompt] { lock.lock(); defer { lock.unlock() }; return asked }
    var combined: String { stdout + stderr }

    func writeStdout(_ text: String) { lock.lock(); out += text; lock.unlock() }
    func writeStderr(_ text: String) { lock.lock(); err += text; lock.unlock() }

    func readLine(prompt: String, silent: Bool) -> String? {
        lock.lock(); defer { lock.unlock() }
        asked.append(Prompt(prompt: prompt, silent: silent))
        return answers.isEmpty ? nil : answers.removeFirst()
    }
}

private final class NDIHidingFileManager: FileManager, @unchecked Sendable {
    override func fileExists(atPath path: String) -> Bool {
        if path.hasPrefix("/Library/NDI SDK for Apple") { return false }
        return super.fileExists(atPath: path)
    }
}

final class CLIRunnerTests: XCTestCase {
    private let token = "tok+en/Secret=="
    private let serverURL = "https://wall.hs-example.de"
    private var tmp: URL!
    private var repo: URL!
    private var paths: ControlPaths!
    private var mac: FakeMac!
    private var log: LogEngine!
    private var ndiSDK: URL!

    override func setUpWithError() throws {
        let fm = FileManager.default
        tmp = fm.temporaryDirectory.appendingPathComponent("CLIRunnerTests-\(UUID().uuidString)", isDirectory: true)
        let home = tmp.appendingPathComponent("home", isDirectory: true)
        repo = tmp.appendingPathComponent("repo", isDirectory: true)
        try fm.createDirectory(at: home, withIntermediateDirectories: true)

        let deploy = repo.appendingPathComponent("deploy/mac", isDirectory: true)
        try fm.createDirectory(at: deploy, withIntermediateDirectories: true)
        for label in [ControlPaths.playerLabel, ControlPaths.workerLabel] {
            let name = label.replacingOccurrences(of: "de.hochschule.", with: "")
            let template = """
            <plist><dict><key>Label</key><string>\(label)</string>
            <key>ProgramArguments</key><array><string>__BIN_DIR__/\(name)</string></array>
            <key>StandardOutPath</key><string>__HOME__/Library/Logs/\(name).log</string></dict></plist>
            """
            try Data(template.utf8).write(to: deploy.appendingPathComponent("\(label).plist"))
        }
        try Data("#!/bin/bash\n".utf8).write(to: deploy.appendingPathComponent("build-control-app.sh"))
        try Data("lockfileVersion: '9.0'\n".utf8).write(to: repo.appendingPathComponent("pnpm-lock.yaml"))

        ndiSDK = tmp.appendingPathComponent("NDI SDK", isDirectory: true)
        try fm.createDirectory(at: ndiSDK.appendingPathComponent("include"), withIntermediateDirectories: true)
        try Data().write(to: ndiSDK.appendingPathComponent("include/Processing.NDI.Lib.h"))

        let live = ControlPaths.live(home: home)
        let legacy = tmp.appendingPathComponent("usr-local-bin", isDirectory: true)
        try fm.createDirectory(at: legacy, withIntermediateDirectories: true)
        paths = ControlPaths(
            homeDirectory: live.homeDirectory, binDirectory: live.binDirectory, playerConfigURL: live.playerConfigURL,
            workerConfigDir: live.workerConfigDir, workerEnvURL: live.workerEnvURL, workerAppURL: live.workerAppURL,
            mediaDirectory: live.mediaDirectory, launchAgentsDirectory: live.launchAgentsDirectory,
            logsDirectory: live.logsDirectory, installerLogURL: live.installerLogURL, playerLogURL: live.playerLogURL,
            workerLogURL: live.workerLogURL, controlAppBundleURL: live.controlAppBundleURL,
            controlSettingsURL: live.controlSettingsURL,
            legacyPlayerBinURL: legacy.appendingPathComponent("wall-player"),
            legacyWorkerBinURL: legacy.appendingPathComponent("wall-worker"))

        let buildDir = tmp.appendingPathComponent("player-build", isDirectory: true)
        try fm.createDirectory(at: buildDir, withIntermediateDirectories: true)
        try Data("BINARY".utf8).write(to: buildDir.appendingPathComponent("wall-player"))
        let marker = paths.controlAppBundleURL.appendingPathComponent(InstallerPipeline.builtCommitMarkerRelativePath)
        try fm.createDirectory(at: marker.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("abc123\n".utf8).write(to: marker)
        mac = FakeMac(buildDir: buildDir, markerURL: marker)

        log = LogEngine(installerLogURL: paths.installerLogURL)
        try writeStatusFiles()
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: tmp)
    }

    // MARK: helpers

    private var mediaDir: URL { paths.homeDirectory.appendingPathComponent("WallMedia", isDirectory: true) }

    private func writeStatusFiles() throws {
        try FileManager.default.createDirectory(at: mediaDir, withIntermediateDirectories: true)
        let plain = ISO8601DateFormatter()
        let player = #"{"updatedAt":"\#(plain.string(from: Date()))","sinkKind":"ndi","ndiActive":true}"#
        try Data(player.utf8).write(to: mediaDir.appendingPathComponent(".player-status.json"))
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let worker = #"{"updatedAt":"\#(fractional.string(from: Date()))","serverReachable":true,"lastHeartbeatOkAt":null,"lastServerError":null,"activeJob":null,"lastCompletedJob":null}"#
        try Data(worker.utf8).write(to: mediaDir.appendingPathComponent(".worker-status.json"))
    }

    private func makeRunner(console: ConsoleIO, ndiPresent: Bool = true) -> CLIRunner {
        let tester = ServerConnectionTester(transport: { request in
            let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
            return (Data(#"{"items":[]}"#.utf8), response)
        })
        let checker = PrerequisiteChecker(
            processRunner: mac, fileManager: ndiPresent ? FileManager.default : NDIHidingFileManager(),
            environment: ndiPresent ? ["NDI_SDK_DIR": ndiSDK.path] : [:])
        let store = ConfigStore(paths: paths)
        let pipeline = InstallerPipeline(
            paths: paths, processRunner: mac, logEngine: log, configStore: store,
            serviceManager: ServiceManager(paths: paths, runner: mac, uid: 501), connectionTester: tester,
            prerequisiteChecker: checker, healthCheckTimeout: 0.3, healthCheckPollInterval: 0.05)
        return CLIRunner(paths: paths, pipeline: pipeline, checker: checker, configStore: store,
                         logEngine: log, console: console)
    }

    private func options(serverURL: String? = nil, deviceToken: String? = nil, repoPath: String? = nil,
                         requireNDI: Bool = false, nonInteractive: Bool = false, verbose: Bool = false) -> CLIOptions {
        CLIOptions(mode: .cli, serverURL: serverURL, deviceToken: deviceToken, mediaDir: nil, binDir: nil,
                   repoPath: repoPath ?? repo.path, skipConnectionTest: false, requireNDI: requireNDI,
                   nonInteractive: nonInteractive, verbose: verbose)
    }

    private func ranPnpmInstall() -> Bool {
        mac.calls.contains { $0.executable == "pnpm" && $0.arguments.contains("install") }
    }

    // MARK: exit codes

    func testReturnsExit0OnSuccessWithCompactStepOutput() async throws {
        let console = FakeConsole(interactive: false)
        let code = await makeRunner(console: console).run(options: options(serverURL: serverURL, deviceToken: token))

        XCTAssertEqual(code, 0, console.combined)
        for number in 1...7 { XCTAssertTrue(console.stdout.contains("[\(number)/7]"), "step \(number)\n\(console.stdout)") }
        XCTAssertTrue(console.prompts.isEmpty)
        let env = try ConfigStore(paths: paths).loadWorkerEnv()
        XCTAssertEqual(env.serverUrl, serverURL)
        XCTAssertEqual(env.deviceToken, token)
    }

    func testReturnsExit2WhenHomebrewIsMissing() async {
        mac.knobs.brewPresent = false
        mac.knobs.nodeVersion = "v18.0.0"
        let console = FakeConsole(interactive: true, answers: [serverURL, token])
        let code = await makeRunner(console: console).run(options: options())

        XCTAssertEqual(code, 2, console.combined)
        XCTAssertTrue(console.combined.contains(InstallerPipeline.homebrewInstallCommand), console.combined)
        XCTAssertTrue(console.prompts.isEmpty, "no prompting while a manual prerequisite is missing")
        XCTAssertFalse(ranPnpmInstall())
    }

    func testReturnsExit0WithWarningWhenNdiMissingAndExit2WhenRequireNdi() async {
        let lenient = FakeConsole(interactive: false)
        let code = await makeRunner(console: lenient, ndiPresent: false)
            .run(options: options(serverURL: serverURL, deviceToken: token))
        XCTAssertEqual(code, 0, lenient.combined)
        XCTAssertTrue(lenient.stdout.contains("NDI SDK for Apple fehlt"), lenient.stdout)

        let strict = FakeConsole(interactive: false)
        let strictCode = await makeRunner(console: strict, ndiPresent: false)
            .run(options: options(serverURL: serverURL, deviceToken: token, requireNDI: true))
        XCTAssertEqual(strictCode, 2, strict.combined)
        XCTAssertTrue(strict.combined.contains("NDI SDK for Apple fehlt"), strict.combined)
    }

    func testReturnsExit1OnTechnicalFailure() async {
        mac.knobs.swiftBuildFails = true
        let console = FakeConsole(interactive: false)
        let code = await makeRunner(console: console).run(options: options(serverURL: serverURL, deviceToken: token))

        XCTAssertEqual(code, 1, console.combined)
        XCTAssertTrue(console.stderr.contains("fehlgeschlagen"), console.stderr)
        XCTAssertTrue(console.stderr.contains(paths.installerLogURL.path), "points at the detail log")
    }

    // MARK: repo path

    func testReturnsExit64WithoutAnyKnownRepoPath() async {
        let console = FakeConsole(interactive: false)
        var opts = options(serverURL: serverURL, deviceToken: token)
        opts = CLIOptions(mode: .cli, serverURL: opts.serverURL, deviceToken: opts.deviceToken, mediaDir: nil, binDir: nil,
                          repoPath: nil, skipConnectionTest: false, requireNDI: false, nonInteractive: false, verbose: false)
        let code = await makeRunner(console: console).run(options: opts)

        XCTAssertEqual(code, 64, console.combined)
        XCTAssertTrue(console.stderr.contains("--repo"), console.stderr)
        XCTAssertFalse(mac.calls.contains { $0.executable == "/bin/launchctl" })
    }

    func testRepoFlagIsPersistedAndStoredRepoPathIsUsedLater() async throws {
        let first = FakeConsole(interactive: false)
        let firstCode = await makeRunner(console: first).run(options: options(serverURL: serverURL, deviceToken: token))
        XCTAssertEqual(firstCode, 0, first.combined)
        XCTAssertEqual(try ConfigStore(paths: paths).loadControlSettings().repoPath, repo.path)

        mac.resetCalls()
        let second = FakeConsole(interactive: false)
        let noRepo = CLIOptions(mode: .cli, serverURL: nil, deviceToken: nil, mediaDir: nil, binDir: nil, repoPath: nil,
                                skipConnectionTest: false, requireNDI: false, nonInteractive: true, verbose: false)
        let secondCode = await makeRunner(console: second).run(options: noRepo)
        XCTAssertEqual(secondCode, 0, second.combined)
        XCTAssertTrue(mac.calls.contains { $0.line == "pnpm --dir \(repo.path) --filter @videowand/worker... --filter {.} install --frozen-lockfile" })
    }

    func testReturnsExit1WhenRepoDirectoryDoesNotExist() async {
        let console = FakeConsole(interactive: false)
        let code = await makeRunner(console: console)
            .run(options: options(serverURL: serverURL, deviceToken: token, repoPath: tmp.appendingPathComponent("nope").path))
        XCTAssertEqual(code, 1, console.combined)
        XCTAssertFalse(mac.calls.contains { $0.executable == "/bin/launchctl" })
    }

    // MARK: configuration & prompting

    func testNonInteractiveWithoutTokenSkipsPromptAndLeavesWorkerUnconfigured() async throws {
        // Interactive terminal, but --non-interactive wins; and a non-TTY must not prompt either.
        let flagged = FakeConsole(interactive: true, answers: [serverURL, token])
        let flaggedCode = await makeRunner(console: flagged).run(options: options(nonInteractive: true))
        XCTAssertEqual(flaggedCode, 0, flagged.combined)
        XCTAssertTrue(flagged.prompts.isEmpty)

        let piped = FakeConsole(interactive: false, answers: [serverURL, token])
        let pipedCode = await makeRunner(console: piped).run(options: options())
        XCTAssertEqual(pipedCode, 0, piped.combined)
        XCTAssertTrue(piped.prompts.isEmpty)

        let env = try ConfigStore(paths: paths).loadWorkerEnv()
        XCTAssertFalse(env.isConfiguredForLaunch)
        XCTAssertTrue(env.deviceToken.isEmpty)
        XCTAssertFalse(mac.calls.contains {
            $0.executable == "/bin/launchctl" && $0.arguments.first == "bootstrap"
                && ($0.arguments.last ?? "").hasSuffix("\(ControlPaths.workerLabel).plist")
        }, "worker must not be started without configuration")
    }

    func testInteractiveTtyPromptsForMissingUrlAndTokenSilently() async throws {
        mac.knobs.echoedSecret = token
        let console = FakeConsole(interactive: true, answers: ["  \(serverURL)  ", "  \(token)\n"])
        let code = await makeRunner(console: console).run(options: options(verbose: true))

        XCTAssertEqual(code, 0, console.combined)
        XCTAssertEqual(console.prompts.map(\.silent), [false, true])
        XCTAssertTrue(console.prompts[0].prompt.contains("Server-URL"), console.prompts[0].prompt)
        XCTAssertTrue(console.prompts[1].prompt.contains("Token"), console.prompts[1].prompt)
        let env = try ConfigStore(paths: paths).loadWorkerEnv()
        XCTAssertEqual(env.serverUrl, serverURL)
        XCTAssertEqual(env.deviceToken, token)

        // The typed token is registered before anything is printed or logged.
        XCTAssertFalse(console.combined.contains(token), console.combined)
        XCTAssertTrue(console.stdout.contains(SecretRedactor.placeholder), "tool output that echoed the token is masked")
        XCTAssertFalse(try String(contentsOf: paths.installerLogURL, encoding: .utf8).contains(token))
    }

    func testOnlyMissingValuesArePromptedFor() async {
        let console = FakeConsole(interactive: true, answers: [token])
        let code = await makeRunner(console: console).run(options: options(serverURL: serverURL))

        XCTAssertEqual(code, 0, console.combined)
        XCTAssertEqual(console.prompts.map(\.silent), [true], "URL came from the flag, only the token is asked for")
    }

    func testStoredConfigurationSuppressesPrompts() async throws {
        let store = ConfigStore(paths: paths)
        try store.saveWorkerEnv(WorkerEnvConfig(serverUrl: serverURL, deviceToken: token, mediaDir: mediaDir.path))
        let console = FakeConsole(interactive: true, answers: ["https://other.example.de", "other"])
        let code = await makeRunner(console: console).run(options: options())

        XCTAssertEqual(code, 0, console.combined)
        XCTAssertTrue(console.prompts.isEmpty)
        let env = try store.loadWorkerEnv()
        XCTAssertEqual(env.serverUrl, serverURL)
        XCTAssertEqual(env.deviceToken, token)
    }

    func testUpdateRunKeepsStoredCalibrationAndAppliesOnlyExplicitFlags() async throws {
        let store = ConfigStore(paths: paths)
        try store.saveWorkerEnv(WorkerEnvConfig(serverUrl: "https://old.example.de", deviceToken: "old-token-value",
                                                mediaDir: mediaDir.path, encoder: .libx264))
        try store.savePlayerConfig(PlayerConfigDocument(mediaDir: mediaDir.path, rotations: [.ccw, .cw, .ccw]))

        let console = FakeConsole(interactive: false)
        let code = await makeRunner(console: console).run(options: options(serverURL: serverURL))

        XCTAssertEqual(code, 0, console.combined)
        let env = try store.loadWorkerEnv()
        XCTAssertEqual(env.serverUrl, serverURL, "explicit flag wins")
        XCTAssertEqual(env.deviceToken, "old-token-value", "not supplied, so kept")
        XCTAssertEqual(env.encoder, .libx264, "encoder calibration survives a CLI update")
        XCTAssertEqual(try store.loadPlayerConfig().rotations, [.ccw, .cw, .ccw], "monitor rotations survive a CLI update")
    }

    // MARK: output

    func testVerboseStreamsRawLogsWhileDefaultShowsCompactSteps() async {
        let compact = FakeConsole(interactive: false)
        let compactCode = await makeRunner(console: compact).run(options: options(serverURL: serverURL, deviceToken: token))
        XCTAssertEqual(compactCode, 0, compact.combined)
        XCTAssertTrue(compact.stdout.contains("[1/7]"))
        XCTAssertFalse(compact.stdout.contains("Build complete!"), "raw tool output stays out of the compact view")
        XCTAssertFalse(compact.stdout.contains("Lockfile"), compact.stdout)

        mac.resetCalls()
        mac.knobs.echoedSecret = token
        let verbose = FakeConsole(interactive: false)
        let verboseCode = await makeRunner(console: verbose)
            .run(options: options(serverURL: serverURL, deviceToken: token, verbose: true))
        XCTAssertEqual(verboseCode, 0, verbose.combined)
        XCTAssertTrue(verbose.stdout.contains("[1/7]"), "compact steps are still shown")
        XCTAssertTrue(verbose.stdout.contains("Build complete!"), verbose.stdout)
        XCTAssertTrue(verbose.stdout.contains("Lockfile is up to date"), verbose.stdout)
        XCTAssertFalse(verbose.combined.contains(token), "verbose output is redacted too")
    }

    func testFlagTokenNeverReachesConsoleOrLogFile() async throws {
        mac.knobs.echoedSecret = token
        let console = FakeConsole(interactive: false)
        let code = await makeRunner(console: console)
            .run(options: options(serverURL: serverURL, deviceToken: token, verbose: true))

        XCTAssertEqual(code, 0, console.combined)
        XCTAssertFalse(console.combined.contains(token))
        XCTAssertFalse(try String(contentsOf: paths.installerLogURL, encoding: .utf8).contains(token))
    }
}
