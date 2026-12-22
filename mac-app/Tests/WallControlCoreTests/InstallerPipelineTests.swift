import XCTest
@testable import WallControlCore

/// Simulates the tools of a Mac mini. Side effects (deploy dir, built player binary, app marker) happen on disk
/// so the pipeline sees the same results a real run would produce.
final class FakeMac: ProcessRunning, @unchecked Sendable {
    struct Call: Equatable {
        let executable: String
        let arguments: [String]
        let environment: [String: String]
        var line: String { ([executable] + arguments).joined(separator: " ") }
    }

    struct Knobs {
        var brewPresent = true
        var nodeVersion = "v20.11.1"
        var upgradedNodeVersion: String?
        var swiftBuildFails = false
        var headCommit = "abc123"
        var blockOnPnpmInstall = false
        var blockOnSwVers = false
        var sharpProbeFailures = 0
        var echoedSecret: String?
    }

    private let lock = NSLock()
    private var recorded: [Call] = []
    private var storedKnobs = Knobs()
    private var bootstrapped: Set<String> = []
    let buildDir: URL
    let markerURL: URL

    init(buildDir: URL, markerURL: URL) {
        self.buildDir = buildDir
        self.markerURL = markerURL
    }

    var knobs: Knobs {
        get { lock.lock(); defer { lock.unlock() }; return storedKnobs }
        set { lock.lock(); storedKnobs = newValue; lock.unlock() }
    }

    var calls: [Call] { lock.lock(); defer { lock.unlock() }; return recorded }
    func resetCalls() { lock.lock(); recorded.removeAll(); lock.unlock() }

    func run(executable: String, arguments: [String], workingDirectory: URL?, environment: [String: String],
             onLine: (@Sendable (ProcessStream, String) -> Void)?) async throws -> CommandOutput {
        let k = record(Call(executable: executable, arguments: arguments, environment: environment))

        if executable == "/usr/bin/sw_vers", k.blockOnSwVers {
            try await Task.sleep(nanoseconds: 30_000_000_000)
        }
        if executable == "pnpm", arguments.contains("install"), k.blockOnPnpmInstall {
            try await Task.sleep(nanoseconds: 30_000_000_000)
        }
        let out = try respond(executable, arguments, k)
        for line in out.stdout.split(separator: "\n") { onLine?(.stdout, String(line)) }
        for line in out.stderr.split(separator: "\n") { onLine?(.stderr, String(line)) }
        return out
    }

    private func consumeSharpFailure() -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard storedKnobs.sharpProbeFailures > 0 else { return false }
        storedKnobs.sharpProbeFailures -= 1
        return true
    }

    private func record(_ call: Call) -> Knobs {
        lock.lock(); defer { lock.unlock() }
        recorded.append(call)
        return storedKnobs
    }

    private func ok(_ stdout: String = "") -> CommandOutput { CommandOutput(exitCode: 0, stdout: stdout, stderr: "") }

    private func respond(_ executable: String, _ args: [String], _ k: Knobs) throws -> CommandOutput {
        let first = args.first ?? ""
        switch executable {
        case "/usr/bin/sw_vers": return ok("14.6.1\n")
        case "/usr/bin/uname": return ok("arm64\n")
        case "/usr/bin/xcode-select": return ok("/Library/Developer/CommandLineTools\n")
        case "/opt/homebrew/bin/brew":
            guard k.brewPresent else { throw ProcessRunnerError.executableNotFound(executable) }
            if first == "upgrade", args.contains("node"), let next = k.upgradedNodeVersion {
                lock.lock(); storedKnobs.nodeVersion = next; lock.unlock()
            }
            return ok("Homebrew 4.4.0\n")
        case "/usr/local/bin/brew": throw ProcessRunnerError.executableNotFound(executable)
        case "/usr/bin/pmset": return ok(" sleep 0\n displaysleep 0\n disksleep 0\n")
        case "ffmpeg", "ffprobe": return ok("version 7.1\n")
        case "node":
            if first == "-v" { return ok(k.nodeVersion + "\n") }
            return ok()
        case "/usr/bin/which":
            return ok("/opt/homebrew/bin/node\n")
        case "/opt/homebrew/bin/node" where first == "-e":
            return consumeSharpFailure()
                ? CommandOutput(exitCode: 1, stdout: "", stderr: "Error: Could not load the \"sharp\" module using the darwin-arm64 runtime\n")
                : ok()
        case "pnpm":
            if first == "-v" { return ok("9.12.0\n") }
            if args.contains("deploy"), let stage = args.last {
                let app = URL(fileURLWithPath: stage)
                try FileManager.default.createDirectory(at: app.appendingPathComponent("dist"), withIntermediateDirectories: true)
                try Data("console.log('worker')".utf8).write(to: app.appendingPathComponent("dist/index.js"))
            }
            if args.contains("install"), let secret = k.echoedSecret {
                return ok("Lockfile is up to date\nWALL_DEVICE_TOKEN=\(secret) leaked by a tool\nraw \(secret)\n")
            }
            return ok("Done\n")
        case "swift":
            if args.contains("--show-bin-path") { return ok(buildDir.path + "\n") }
            if k.swiftBuildFails {
                return CommandOutput(exitCode: 1, stdout: "", stderr: "Sources/wall-player/main.swift:3:1: error: cannot find 'x' in scope\n")
            }
            return ok("Build complete!\n")
        case "/usr/bin/git":
            if args.contains("rev-parse") { return ok(k.headCommit + "\n") }
            return ok()
        case "/bin/bash":
            try FileManager.default.createDirectory(at: markerURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data((k.headCommit + "\n").utf8).write(to: markerURL)
            return ok("Videowand.app gebaut\n")
        case "/usr/bin/plutil": return ok()
        case "/bin/launchctl":
            lock.lock(); defer { lock.unlock() }
            switch first {
            case "bootstrap":
                if let plist = args.last { bootstrapped.insert(URL(fileURLWithPath: plist).deletingPathExtension().lastPathComponent) }
                return ok()
            case "bootout":
                if let target = args.last { bootstrapped.remove(String(target.split(separator: "/").last ?? "")) }
                return ok()
            case "print":
                let label = String(args.last?.split(separator: "/").last ?? "")
                guard bootstrapped.contains(label) else {
                    return CommandOutput(exitCode: 113, stdout: "", stderr: "Could not find service")
                }
                return ok("gui/501/\(label) = {\n\tstate = running\n\tpid = 4242\n}\n")
            default: return ok()
            }
        default:
            return ok()
        }
    }
}

private final class IsolatedFileManager: FileManager, @unchecked Sendable {
    override func fileExists(atPath path: String) -> Bool {
        if path.hasPrefix("/Library/NDI SDK for Apple") { return false }
        return super.fileExists(atPath: path)
    }
}

final class TransportProbe: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0
    var reachable = true
    var calls: Int { lock.lock(); defer { lock.unlock() }; return count }
    func hit() { lock.lock(); count += 1; lock.unlock() }
}

final class InstallerPipelineTests: XCTestCase {
    private let token = "tok+en/Secret=="
    private var tmp: URL!
    private var repo: URL!
    private var paths: ControlPaths!
    private var mac: FakeMac!
    private var log: LogEngine!
    private var probe: TransportProbe!
    private var ndiSDK: URL!
    private var checkerEnvironment: [String: String] = [:]

    override func setUpWithError() throws {
        let fm = FileManager.default
        tmp = fm.temporaryDirectory.appendingPathComponent("InstallerPipelineTests-\(UUID().uuidString)", isDirectory: true)
        let home = tmp.appendingPathComponent("home", isDirectory: true)
        repo = tmp.appendingPathComponent("repo", isDirectory: true)
        try fm.createDirectory(at: home, withIntermediateDirectories: true)

        // Fake repo with plist templates that use the Task-9 placeholders.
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

        // NDI SDK in a temp location, announced through NDI_SDK_DIR.
        ndiSDK = tmp.appendingPathComponent("NDI SDK", isDirectory: true)
        try fm.createDirectory(at: ndiSDK.appendingPathComponent("include"), withIntermediateDirectories: true)
        try Data().write(to: ndiSDK.appendingPathComponent("include/Processing.NDI.Lib.h"))
        checkerEnvironment = ["NDI_SDK_DIR": ndiSDK.path]

        // Legacy binaries are redirected into the sandbox: a test must never touch /usr/local/bin.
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
        mac = FakeMac(buildDir: buildDir, markerURL: marker)
        try fm.createDirectory(at: marker.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("abc123\n".utf8).write(to: marker)

        log = LogEngine(installerLogURL: paths.installerLogURL)
        probe = TransportProbe()
        try writePlayerStatus(sinkKind: "ndi")
        try writeWorkerStatus(serverReachable: true)
    }

    override func tearDownWithError() throws {
        if let enumerator = FileManager.default.enumerator(at: tmp, includingPropertiesForKeys: nil) {
            for case let url as URL in enumerator {
                try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: url.path)
            }
        }
        try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: tmp.path)
        try? FileManager.default.removeItem(at: tmp)
    }

    // MARK: helpers

    private var mediaDir: URL { paths.homeDirectory.appendingPathComponent("WallMedia", isDirectory: true) }

    private func writePlayerStatus(sinkKind: String) throws {
        try FileManager.default.createDirectory(at: mediaDir, withIntermediateDirectories: true)
        let formatter = ISO8601DateFormatter()
        let json = #"{"updatedAt":"\#(formatter.string(from: Date()))","sinkKind":"\#(sinkKind)","ndiActive":true}"#
        try Data(json.utf8).write(to: mediaDir.appendingPathComponent(".player-status.json"))
    }

    private func writeWorkerStatus(serverReachable: Bool) throws {
        try FileManager.default.createDirectory(at: mediaDir, withIntermediateDirectories: true)
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let json = #"{"updatedAt":"\#(formatter.string(from: Date()))","serverReachable":\#(serverReachable),"lastHeartbeatOkAt":null,"lastServerError":null,"activeJob":null,"lastCompletedJob":null}"#
        try Data(json.utf8).write(to: mediaDir.appendingPathComponent(".worker-status.json"))
    }

    private func makePipeline() -> InstallerPipeline {
        let probe = self.probe!
        let tester = ServerConnectionTester(transport: { request in
            probe.hit()
            guard probe.reachable else { throw URLError(.notConnectedToInternet) }
            let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
            return (Data(#"{"items":[]}"#.utf8), response)
        })
        return InstallerPipeline(
            paths: paths, processRunner: mac, logEngine: log, configStore: ConfigStore(paths: paths),
            serviceManager: ServiceManager(paths: paths, runner: mac, uid: 501), connectionTester: tester,
            prerequisiteChecker: PrerequisiteChecker(processRunner: mac, fileManager: IsolatedFileManager(),
                                                     environment: checkerEnvironment),
            healthCheckTimeout: 0.3, healthCheckPollInterval: 0.05)
    }

    private func request(serverURL: String = "https://wall.hs-example.de", token: String? = nil) -> InstallRequest {
        InstallRequest(repoURL: repo, serverURL: serverURL, deviceToken: token ?? self.token,
                       mediaDir: mediaDir.path, encoder: .videotoolbox, rotations: [.cw, .ccw, .cw],
                       runGitPull: false, forcePnpmInstall: false, skipConnectionTest: false,
                       requireNDI: false, enableMenuBarAutostart: false)
    }

    private func states(_ pipeline: InstallerPipeline) -> [StepState] { pipeline.steps.map(\.state) }

    private func step(_ pipeline: InstallerPipeline, _ id: StepID) -> StepProgress {
        pipeline.steps.first { $0.id == id }!
    }

    private func bootstrapped(_ label: String) -> Bool {
        mac.calls.contains { $0.executable == "/bin/launchctl" && $0.arguments.first == "bootstrap"
            && ($0.arguments.last ?? "").hasSuffix("\(label).plist") }
    }

    // MARK: tests

    func testHappyPathExecutesAll7StepsAndProducesLauncherWithNoSudo() async throws {
        mac.knobs.echoedSecret = token
        let pipeline = makePipeline()
        let updates = UpdateRecorder()
        pipeline.onStepUpdate = { updates.append($0) }

        let outcome = await pipeline.run(request: request(token: "  \(token)\n"))

        XCTAssertEqual(pipeline.steps.map(\.id), StepID.allCases)
        XCTAssertEqual(pipeline.steps.map(\.number), Array(1...7))
        XCTAssertEqual(states(pipeline), Array(repeating: .succeeded, count: 7),
                       pipeline.steps.map { "\($0.id): \($0.summaryLines) \(String(describing: $0.actionableError))" }.joined(separator: "\n"))
        XCTAssertTrue(outcome.overallSuccess)
        XCTAssertFalse(outcome.hasWarnings)
        XCTAssertFalse(outcome.appRestartRecommended)
        XCTAssertNil(outcome.legacyCleanupCommand)
        XCTAssertNil(outcome.homebrewInstallCommand)
        XCTAssertTrue(pipeline.steps.allSatisfy { $0.startedAt != nil && $0.endedAt != nil })
        XCTAssertTrue(updates.all.contains { $0.id == .player && $0.state == .running })

        let fm = FileManager.default
        // Launcher lives in ControlPaths.binDirectory and points at the deployed bundle.
        let launcher = paths.binDirectory.appendingPathComponent("wall-worker")
        XCTAssertTrue(fm.isExecutableFile(atPath: launcher.path))
        let launcherText = try String(contentsOf: launcher, encoding: .utf8)
        XCTAssertTrue(launcherText.contains(paths.workerAppURL.appendingPathComponent("dist/index.js").path))
        XCTAssertTrue(launcherText.contains("/opt/homebrew/bin/node"))
        XCTAssertTrue(launcherText.contains(paths.workerEnvURL.path))
        XCTAssertTrue(fm.fileExists(atPath: paths.workerAppURL.appendingPathComponent("dist/index.js").path))
        XCTAssertFalse(fm.fileExists(atPath: paths.workerConfigDir.appendingPathComponent("app.new").path))
        XCTAssertTrue(fm.isExecutableFile(atPath: paths.binDirectory.appendingPathComponent("wall-player").path))

        // Initial playlist.
        let playlist = try JSONSerialization.jsonObject(with: Data(contentsOf: mediaDir.appendingPathComponent("playlist.json"))) as? [String: Any]
        XCTAssertEqual(playlist?["revision"] as? Int, 0)
        XCTAssertEqual((playlist?["items"] as? [Any])?.count, 0)
        XCTAssertTrue(playlist?["playNow"] is NSNull)

        // Plists point at the bin directory; both services started; no sudo anywhere.
        let workerPlist = try String(contentsOf: paths.launchAgentsDirectory.appendingPathComponent("\(ControlPaths.workerLabel).plist"), encoding: .utf8)
        XCTAssertTrue(workerPlist.contains(paths.binDirectory.appendingPathComponent("wall-worker").path))
        XCTAssertFalse(workerPlist.contains("__"))
        XCTAssertTrue(bootstrapped(ControlPaths.playerLabel))
        XCTAssertTrue(bootstrapped(ControlPaths.workerLabel))
        XCTAssertFalse(mac.calls.contains { $0.line.contains("sudo") })
        XCTAssertTrue(mac.calls.contains {
            $0.line == "pnpm --dir \(repo.path) --filter @videowand/worker... --filter {.} install --frozen-lockfile"
        })
        XCTAssertTrue(mac.calls.contains { $0.executable == "swift" && $0.arguments.starts(with: ["build", "-c", "release"])
            && $0.environment["NDI_SDK_DIR"] == ndiSDK.path })

        // Configuration written with trimmed token, 0600; player config carries the requested rotations.
        let env = try ConfigStore(paths: paths).loadWorkerEnv()
        XCTAssertEqual(env.deviceToken, token)
        XCTAssertEqual(env.serverUrl, "https://wall.hs-example.de")
        let mode = try fm.attributesOfItem(atPath: paths.workerEnvURL.path)[.posixPermissions] as? NSNumber
        XCTAssertEqual(mode?.intValue, 0o600)
        XCTAssertEqual(try ConfigStore(paths: paths).loadPlayerConfig().rotations, [.cw, .ccw, .cw])
        XCTAssertEqual(probe.calls, 1)

        // The token never reaches logs, step summaries or callbacks.
        let installerLog = try String(contentsOf: paths.installerLogURL, encoding: .utf8)
        XCTAssertFalse(installerLog.contains(token))
        XCTAssertTrue(installerLog.contains(SecretRedactor.placeholder))
        XCTAssertFalse(log.rawEntries().contains { $0.message.contains(token) })
        XCTAssertFalse(updates.all.contains { $0.summaryLines.joined().contains(token) })
    }

    func testDependencyInstallIsFilteredToWorkerGraphAndWorkspaceRoot() async {
        mac.knobs.echoedSecret = token
        var forced = request()
        forced.forcePnpmInstall = true
        _ = await makePipeline().run(request: forced)

        XCTAssertEqual(StepID.dependencies.number, 3)
        let installs = mac.calls.filter { $0.executable == "pnpm" && $0.arguments.contains("install") }
        XCTAssertEqual(installs.count, 1, installs.map(\.line).joined(separator: "\n"))
        let args = installs.first?.arguments ?? []
        XCTAssertEqual(args, ["--dir", repo.path, "--filter", "@videowand/worker...", "--filter", "{.}",
                              "install", "--frozen-lockfile"])
        // Never an unfiltered workspace install (would build server-only better-sqlite3 on Node 26).
        XCTAssertFalse(installs.contains { !$0.arguments.contains("--filter") })
    }

    func testRelativeMediaDirFailsStep2BeforeWritingAnyConfig() async throws {
        var relative = request()
        relative.mediaDir = "WallMedia"
        let pipeline = makePipeline()
        let outcome = await pipeline.run(request: relative)

        XCTAssertFalse(outcome.overallSuccess)
        XCTAssertEqual(step(pipeline, .prerequisites).state, .succeeded)
        XCTAssertEqual(step(pipeline, .configuration).state, .failed)
        let error = step(pipeline, .configuration).actionableError
        XCTAssertEqual(error?.title, "Medienordner ungültig")
        XCTAssertTrue(error?.reason.contains("WallMedia") ?? false)
        XCTAssertFalse(FileManager.default.fileExists(atPath: paths.workerEnvURL.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: paths.playerConfigURL.path))

        // `~/…` stays valid.
        XCTAssertTrue(InstallerPipeline.isAbsoluteMediaDirInput("~/WallMedia"))
        XCTAssertTrue(InstallerPipeline.isAbsoluteMediaDirInput("/Users/x/WallMedia"))
        XCTAssertFalse(InstallerPipeline.isAbsoluteMediaDirInput("WallMedia"))
        XCTAssertFalse(InstallerPipeline.isAbsoluteMediaDirInput("~other/WallMedia"))
    }

    func testInstallsWithoutHomebrewWhenAllToolsArePresent() async {
        mac.knobs.brewPresent = false
        let outcome = await makePipeline().run(request: request())

        XCTAssertTrue(outcome.overallSuccess)
        XCTAssertNil(outcome.homebrewInstallCommand)
    }

    func testMissingHomebrewFailsStep1WithActionableCommand() async {
        mac.knobs.brewPresent = false
        mac.knobs.nodeVersion = "v18.0.0"
        let pipeline = makePipeline()
        let outcome = await pipeline.run(request: request())

        XCTAssertFalse(outcome.overallSuccess)
        XCTAssertEqual(outcome.homebrewInstallCommand, InstallerPipeline.homebrewInstallCommand)
        XCTAssertEqual(InstallerPipeline.homebrewInstallCommand,
                       #"/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)""#)
        XCTAssertEqual(states(pipeline), [.failed] + Array(repeating: StepState.pending, count: 6))
        let error = step(pipeline, .prerequisites).actionableError
        XCTAssertEqual(error?.title, "Homebrew fehlt")
        XCTAssertTrue(error?.suggestedFix.contains(InstallerPipeline.homebrewInstallCommand) ?? false)
        XCTAssertEqual(error?.canRetryStep, true)
        XCTAssertFalse(mac.calls.contains { $0.executable == "pnpm" && $0.arguments.contains("install") })
        XCTAssertFalse(mac.calls.contains { $0.executable == "/bin/launchctl" })
    }

    func testAutoInstallsMissingBrewToolsInStep1() async {
        mac.knobs.nodeVersion = "v18.19.0"
        let pipeline = makePipeline()
        _ = await pipeline.run(request: request())
        XCTAssertTrue(mac.calls.contains { $0.line == "/opt/homebrew/bin/brew upgrade node" })
        XCTAssertTrue(mac.calls.contains { $0.line == "/opt/homebrew/bin/brew install node" })
        // The fake keeps reporting Node 18, so the re-check fails the step with a clear hint.
        XCTAssertEqual(step(pipeline, .prerequisites).state, .failed)
        XCTAssertEqual(step(pipeline, .prerequisites).actionableError?.title, "Node.js ist zu alt (benötigt ≥ 20)")
    }

    func testOutdatedNodeRunsBrewUpgradeBeforeInstall() async {
        mac.knobs.nodeVersion = "v18.19.0"
        mac.knobs.upgradedNodeVersion = "v22.14.0"
        let pipeline = makePipeline()
        let outcome = await pipeline.run(request: request())
        XCTAssertTrue(outcome.overallSuccess)
        XCTAssertEqual(step(pipeline, .prerequisites).state, .succeeded)
        XCTAssertTrue(mac.calls.contains { $0.line == "/opt/homebrew/bin/brew upgrade node" })
        XCTAssertFalse(mac.calls.contains { $0.line.hasPrefix("/opt/homebrew/bin/brew install") })
    }

    func testSimulatingPlayerIsReportedAsWarningNotAsRealNdi() async throws {
        try writePlayerStatus(sinkKind: "simulation")
        let pipeline = makePipeline()

        let outcome = await pipeline.run(request: request())

        XCTAssertTrue(outcome.hasWarnings)
        XCTAssertEqual(step(pipeline, .verification).state, .warning)
        let messages = log.compactEntries(source: .installer).map(\.message)
        XCTAssertTrue(messages.contains { $0.contains("Simulation") && $0.contains("kein NDI") }, "\(messages)")
    }

    func testPrefilledRequestPreservesStoredEncoderAndRotationsDuringUpdate() async throws {
        let store = ConfigStore(paths: paths)
        try store.saveWorkerEnv(WorkerEnvConfig(
            serverUrl: "https://wall.hs-example.de", deviceToken: token,
            mediaDir: mediaDir.path, encoder: .libx264))
        var initialPlayer = PlayerConfigDocument(mediaDir: mediaDir.path)
        initialPlayer.rotations = [.cw, .ccw, .cw]
        try store.savePlayerConfig(initialPlayer)

        let prefilled = InstallRequest.prefilled(repoURL: repo, configStore: store)
        XCTAssertEqual(prefilled.encoder, .libx264)
        XCTAssertEqual(prefilled.rotations, [.cw, .ccw, .cw])

        let pipeline = makePipeline()
        let outcome = await pipeline.run(request: prefilled)
        XCTAssertTrue(outcome.overallSuccess)

        let savedEnv = try store.loadWorkerEnv()
        let savedPlayer = try store.loadPlayerConfig()
        XCTAssertEqual(savedEnv.encoder, .libx264)
        XCTAssertEqual(savedPlayer.rotations, [.cw, .ccw, .cw])
    }

    func testMissingNdiProducesWarningByDefaultAndFailsWhenRequireNdiIsSet() async {
        checkerEnvironment = [:]
        let pipeline = makePipeline()
        let outcome = await pipeline.run(request: request())

        XCTAssertEqual(step(pipeline, .prerequisites).state, .warning)
        XCTAssertTrue(step(pipeline, .prerequisites).summaryLines.contains { $0.contains("https://ndi.video") })
        XCTAssertTrue(outcome.overallSuccess)
        XCTAssertTrue(outcome.hasWarnings)
        XCTAssertEqual(step(pipeline, .player).state, .succeeded)
        XCTAssertFalse(mac.calls.contains { $0.executable == "swift" && $0.environment["NDI_SDK_DIR"] != nil })

        var strict = request()
        strict.requireNDI = true
        mac.resetCalls()
        let strictPipeline = makePipeline()
        let strictOutcome = await strictPipeline.run(request: strict)
        XCTAssertFalse(strictOutcome.overallSuccess)
        XCTAssertEqual(states(strictPipeline), [.failed] + Array(repeating: StepState.pending, count: 6))
        XCTAssertEqual(step(strictPipeline, .prerequisites).actionableError?.title, "NDI SDK for Apple fehlt")
        XCTAssertFalse(mac.calls.contains { $0.executable == "swift" })
    }

    func testPlaceholderConfigInstallsWorkerPlistWithoutStartingAndWarnsSteps6And7() async {
        let pipeline = makePipeline()
        let outcome = await pipeline.run(request: request(serverURL: "https://wall.example.org", token: "change-me-too"))

        XCTAssertEqual(step(pipeline, .services).state, .warning)
        XCTAssertEqual(step(pipeline, .verification).state, .warning)
        XCTAssertEqual(Array(states(pipeline).prefix(5)), Array(repeating: .succeeded, count: 5))
        XCTAssertTrue(outcome.overallSuccess)
        XCTAssertTrue(outcome.hasWarnings)
        XCTAssertTrue(FileManager.default.fileExists(
            atPath: paths.launchAgentsDirectory.appendingPathComponent("\(ControlPaths.workerLabel).plist").path))
        XCTAssertFalse(bootstrapped(ControlPaths.workerLabel))
        XCTAssertTrue(bootstrapped(ControlPaths.playerLabel))
        XCTAssertEqual(probe.calls, 0, "no connection test without real server data")
    }

    func testEmptyRequestKeepsExistingValidWorkerConfig() async throws {
        try ConfigStore(paths: paths).saveWorkerEnv(WorkerEnvConfig(
            serverUrl: "https://wall.hs-example.de", deviceToken: token, mediaDir: mediaDir.path,
            extraEntries: ["WALL_FFMPEG_THREADS": "2"]))
        let pipeline = makePipeline()
        let outcome = await pipeline.run(request: request(serverURL: "", token: ""))

        XCTAssertTrue(outcome.overallSuccess)
        let env = try ConfigStore(paths: paths).loadWorkerEnv()
        XCTAssertEqual(env.deviceToken, token)
        XCTAssertEqual(env.extraEntries["WALL_FFMPEG_THREADS"], "2")
        XCTAssertTrue(bootstrapped(ControlPaths.workerLabel))
        XCTAssertFalse(log.rawEntries().contains { $0.message.contains(token) })
    }

    func testOfflineSkipWithValidConfigStartsWorkerAndWarnsStep7IfUnreachable() async throws {
        try writeWorkerStatus(serverReachable: false)
        probe.reachable = false
        var offline = request()
        offline.skipConnectionTest = true
        let pipeline = makePipeline()
        let outcome = await pipeline.run(request: offline)

        XCTAssertEqual(probe.calls, 0)
        XCTAssertTrue(step(pipeline, .configuration).summaryLines.contains { $0.contains("übersprungen") })
        XCTAssertTrue(bootstrapped(ControlPaths.workerLabel))
        XCTAssertEqual(step(pipeline, .services).state, .succeeded)
        XCTAssertEqual(step(pipeline, .verification).state, .warning)
        XCTAssertTrue(outcome.overallSuccess)
        XCTAssertTrue(outcome.hasWarnings)
    }

    func testFailedConnectionTestOnlyWarnsAndStillStartsWorker() async {
        probe.reachable = false
        let pipeline = makePipeline()
        let outcome = await pipeline.run(request: request())
        XCTAssertEqual(probe.calls, 1)
        XCTAssertEqual(step(pipeline, .configuration).state, .warning)
        XCTAssertTrue(bootstrapped(ControlPaths.workerLabel))
        XCTAssertTrue(outcome.overallSuccess)
    }

    func testSelfUpdateCheckSkipsRebuildWhenMarkerMatchesAndSetsRestartFlagWhenRebuilt() async throws {
        let pipeline = makePipeline()
        let current = await pipeline.run(request: request())
        XCTAssertFalse(mac.calls.contains { $0.executable == "/bin/bash" })
        XCTAssertFalse(current.appRestartRecommended)

        mac.knobs.headCommit = "def456"
        mac.resetCalls()
        let updated = await makePipeline().run(request: request())
        let script = repo.appendingPathComponent("deploy/mac/build-control-app.sh").path
        XCTAssertTrue(mac.calls.contains { $0.executable == "/bin/bash" && $0.arguments == [script] })
        XCTAssertTrue(updated.appRestartRecommended)
        XCTAssertTrue(updated.overallSuccess)
        let marker = try String(contentsOf: paths.controlAppBundleURL
            .appendingPathComponent(InstallerPipeline.builtCommitMarkerRelativePath), encoding: .utf8)
        XCTAssertEqual(marker.trimmingCharacters(in: .whitespacesAndNewlines), "def456")
    }

    func testLegacyBinariesAreRemovedOrReportedWithCleanupCommand() async throws {
        let fm = FileManager.default
        try Data("old".utf8).write(to: paths.legacyPlayerBinURL)
        let removed = await makePipeline().run(request: request())
        XCTAssertFalse(fm.fileExists(atPath: paths.legacyPlayerBinURL.path))
        XCTAssertNil(removed.legacyCleanupCommand)
        XCTAssertFalse(removed.hasWarnings)

        try Data("old".utf8).write(to: paths.legacyWorkerBinURL)
        try fm.setAttributes([.posixPermissions: 0o555], ofItemAtPath: paths.legacyWorkerBinURL.deletingLastPathComponent().path)
        let pipeline = makePipeline()
        let blocked = await pipeline.run(request: request())
        XCTAssertEqual(blocked.legacyCleanupCommand, "sudo rm -f \(paths.legacyWorkerBinURL.path)")
        XCTAssertEqual(step(pipeline, .services).state, .warning)
        XCTAssertEqual(step(pipeline, .verification).state, .warning)
        XCTAssertTrue(blocked.overallSuccess)
    }

    func testResumeFromFailedStepPreservesEarlierSucceededSteps() async throws {
        mac.knobs.swiftBuildFails = true
        let pipeline = makePipeline()
        let failed = await pipeline.run(request: request())

        XCTAssertFalse(failed.overallSuccess)
        XCTAssertEqual(states(pipeline), [.succeeded, .succeeded, .succeeded, .succeeded, .failed, .pending, .pending])
        let playerError = try XCTUnwrap(step(pipeline, .player).actionableError)
        XCTAssertEqual(playerError.title, "Swift-Build fehlgeschlagen")
        XCTAssertTrue(playerError.canRetryStep)
        let before = Array(pipeline.steps.prefix(4))

        mac.knobs.swiftBuildFails = false
        mac.resetCalls()
        let resumed = await pipeline.resume(from: .player, request: request())

        XCTAssertTrue(resumed.overallSuccess)
        XCTAssertEqual(Array(pipeline.steps.prefix(4)), before, "earlier steps keep state and timestamps")
        XCTAssertEqual(states(pipeline), Array(repeating: .succeeded, count: 7))
        XCTAssertNil(step(pipeline, .player).actionableError)
        let lines = mac.calls.map(\.line)
        XCTAssertFalse(lines.contains { $0.contains("brew") || $0.contains("install --frozen-lockfile") || $0.contains("deploy") })
        XCTAssertTrue(lines.contains { $0.hasPrefix("swift build -c release") })
        XCTAssertTrue(bootstrapped(ControlPaths.workerLabel))
    }

    func testSharpProbeFailureTriggersRebuildAndWarnsWhenItStaysBroken() async {
        mac.knobs.sharpProbeFailures = 1
        let pipeline = makePipeline()
        _ = await pipeline.run(request: request())
        XCTAssertTrue(mac.calls.contains { $0.line == "pnpm rebuild sharp" })
        XCTAssertEqual(step(pipeline, .worker).state, .succeeded)

        mac.knobs.sharpProbeFailures = 2
        let broken = makePipeline()
        let outcome = await broken.run(request: request())
        XCTAssertEqual(step(broken, .worker).state, .warning)
        XCTAssertEqual(step(broken, .worker).actionableError?.title, "Natives sharp-Modul fehlt oder passt nicht zur Architektur")
        XCTAssertTrue(outcome.overallSuccess)
    }

    func testCancellationDuringPrerequisitesIsNotReportedAsMissingTool() async {
        mac.knobs.blockOnSwVers = true
        let pipeline = makePipeline()
        let plain = request()
        let task = Task { await pipeline.run(request: plain) }
        for _ in 0..<200 where !mac.calls.contains(where: { $0.executable == "/usr/bin/sw_vers" }) {
            try? await Task.sleep(nanoseconds: 10_000_000)
        }
        task.cancel()
        let outcome = await task.value

        XCTAssertNil(outcome.homebrewInstallCommand)
        XCTAssertEqual(states(pipeline), [.failed] + Array(repeating: StepState.pending, count: 6))
        XCTAssertEqual(step(pipeline, .prerequisites).actionableError?.title, "Installation abgebrochen")
    }

    func testCancellationStopsPipelineAndKeepsFinishedStepsGreen() async {
        mac.knobs.blockOnPnpmInstall = true
        var forced = request()
        forced.forcePnpmInstall = true
        let pipeline = makePipeline()
        let task = Task { await pipeline.run(request: forced) }
        for _ in 0..<200 where step(pipeline, .dependencies).state != .running {
            try? await Task.sleep(nanoseconds: 10_000_000)
        }
        task.cancel()
        let outcome = await task.value

        XCTAssertFalse(outcome.overallSuccess)
        XCTAssertEqual(states(pipeline), [.succeeded, .succeeded, .failed, .pending, .pending, .pending, .pending])
        XCTAssertEqual(step(pipeline, .dependencies).actionableError?.title, "Installation abgebrochen")
    }
}

private final class UpdateRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private var items: [StepProgress] = []
    func append(_ p: StepProgress) { lock.lock(); items.append(p); lock.unlock() }
    var all: [StepProgress] { lock.lock(); defer { lock.unlock() }; return items }
}
