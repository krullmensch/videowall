import XCTest
@testable import WallControlCore

private final class MockRunner: ProcessRunning, @unchecked Sendable {
    struct Call: Equatable { let executable: String; let arguments: [String] }
    private let lock = NSLock()
    private var recorded: [Call] = []
    /// Maps "executable first-argument" prefix to a canned result; default is success.
    private var storedResults: [String: CommandOutput] = [:]
    var results: [String: CommandOutput] {
        get { lock.lock(); defer { lock.unlock() }; return storedResults }
        set { lock.lock(); storedResults = newValue; lock.unlock() }
    }

    /// Number of upcoming `launchctl bootstrap` calls that fail with exit code 5 (old process still exiting).
    private var storedBusyBootstraps = 0
    var busyBootstraps: Int {
        get { lock.lock(); defer { lock.unlock() }; return storedBusyBootstraps }
        set { lock.lock(); storedBusyBootstraps = newValue; lock.unlock() }
    }

    var calls: [Call] { lock.lock(); defer { lock.unlock() }; return recorded }

    func run(executable: String, arguments: [String], workingDirectory: URL?,
             environment: [String: String], onLine: (@Sendable (ProcessStream, String) -> Void)?) async throws -> CommandOutput {
        record(executable, arguments)
    }

    private func record(_ executable: String, _ arguments: [String]) -> CommandOutput {
        lock.lock(); defer { lock.unlock() }
        recorded.append(Call(executable: executable, arguments: arguments))
        if arguments.first == "bootstrap", storedBusyBootstraps > 0 {
            storedBusyBootstraps -= 1
            return CommandOutput(exitCode: 5, stdout: "", stderr: "Bootstrap failed: 5: Input/output error")
        }
        let key = ([executable.split(separator: "/").last.map(String.init) ?? executable] + arguments.prefix(1)).joined(separator: " ")
        return storedResults[key] ?? CommandOutput(exitCode: 0, stdout: "", stderr: "")
    }
}

final class ServiceManagerTests: XCTestCase {
    private var home: URL!
    private var paths: ControlPaths!
    private var runner: MockRunner!
    private var manager: ServiceManager!

    override func setUpWithError() throws {
        home = FileManager.default.temporaryDirectory
            .appendingPathComponent("ServiceManagerTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
        paths = ControlPaths.live(home: home)
        runner = MockRunner()
        manager = ServiceManager(paths: paths, runner: runner, uid: 501, bootstrapRetryDelay: 1_000_000)
    }

    override func tearDownWithError() throws {
        // Directories may have been made read-only by a test.
        if let enumerator = FileManager.default.enumerator(at: home, includingPropertiesForKeys: nil) {
            for case let url as URL in enumerator {
                try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: url.path)
            }
        }
        try? FileManager.default.removeItem(at: home)
    }

    private let template = """
    <plist><dict>
    <key>ProgramArguments</key><array><string>__BIN_DIR__/wall-worker</string></array>
    <key>StandardOutPath</key><string>__HOME__/Library/Logs/wall-worker.log</string>
    <key>X</key><string>__HOME__</string>
    </dict></plist>
    """

    func testRenderPlistReplacesHomeAndBinDir() {
        let out = manager.renderPlist(template: template, homePath: "/Users/t", binPath: "/Users/t/Library/Application Support/videowand/bin")
        XCTAssertFalse(out.contains("__HOME__"))
        XCTAssertFalse(out.contains("__BIN_DIR__"))
        XCTAssertTrue(out.contains("<string>/Users/t/Library/Application Support/videowand/bin/wall-worker</string>"))
        XCTAssertTrue(out.contains("<string>/Users/t/Library/Logs/wall-worker.log</string>"))
        XCTAssertEqual(out.components(separatedBy: "/Users/t<").count - 1, 1)
    }

    func testRenderPlistXmlEscapesSubstitutedValues() {
        let out = manager.renderPlist(template: "<string>__HOME__</string>", homePath: "/Users/a&b<c>", binPath: "/b")
        XCTAssertEqual(out, "<string>/Users/a&amp;b&lt;c&gt;</string>")
    }

    private let runningFixture = """
    gui/501/de.hochschule.wall-worker = {
    \tactive count = 1
    \tpath = /Users/t/Library/LaunchAgents/de.hochschule.wall-worker.plist
    \ttype = LaunchAgent
    \tstate = running

    \tprogram = /bin/sh
    \truns = 2
    \tpid = 4242
    \timmediate reason = inefficient
    \tlast exit code = 1
    }
    """

    private let stoppedFixture = """
    gui/501/de.hochschule.wall-player = {
    \tactive count = 0
    \tstate = not running
    \truns = 1
    \tlast exit code = 0
    }
    """

    private let neverRanFixture = """
    gui/501/de.hochschule.wall-player = {
    \tstate = waiting
    \truns = 0
    \tlast exit code = (never exited)
    }
    """

    private let crashLoopFixture = """
    gui/501/de.hochschule.wall-worker = {
    \tstate = spawn scheduled
    \truns = 9
    \tlast exit code = 78
    \tjob state = exited
    }
    """

    func testParseLaunchctlPrintDetectsRunningStoppedAndCrashLoop() {
        let label = "de.hochschule.wall-worker"
        let running = manager.parseLaunchctlPrint(runningFixture, label: label)
        XCTAssertEqual(running.runState, .running)
        XCTAssertEqual(running.pid, 4242)
        XCTAssertEqual(running.lastExitCode, 1)
        XCTAssertEqual(running.label, label)

        let stopped = manager.parseLaunchctlPrint(stoppedFixture, label: label)
        XCTAssertEqual(stopped.runState, .stopped)
        XCTAssertNil(stopped.pid)
        XCTAssertEqual(stopped.lastExitCode, 0)

        let never = manager.parseLaunchctlPrint(neverRanFixture, label: label)
        XCTAssertEqual(never.runState, .stopped)
        XCTAssertNil(never.lastExitCode)

        let crash = manager.parseLaunchctlPrint(crashLoopFixture, label: label)
        XCTAssertEqual(crash.runState, .crashLoop)
        XCTAssertEqual(crash.lastExitCode, 78)
        XCTAssertNil(crash.pid)

        let garbage = manager.parseLaunchctlPrint("no useful lines here", label: label)
        XCTAssertEqual(garbage.runState, .unknown)
    }

    func testStatusCombinesPlistPresenceAndLaunchctlPrint() async throws {
        let label = ControlPaths.workerLabel
        let notInstalled = await manager.status(label: label)
        XCTAssertEqual(notInstalled.runState, .notInstalled)
        XCTAssertTrue(runner.calls.isEmpty, "no launchctl call without an installed plist")

        try FileManager.default.createDirectory(at: paths.launchAgentsDirectory, withIntermediateDirectories: true)
        try "<plist/>".write(to: paths.launchAgentsDirectory.appendingPathComponent("\(label).plist"), atomically: true, encoding: .utf8)

        runner.results["launchctl print"] = CommandOutput(exitCode: 113, stdout: "", stderr: "Could not find service")
        let unloaded = await manager.status(label: label)
        XCTAssertEqual(unloaded.runState, .stopped)

        runner.results["launchctl print"] = CommandOutput(exitCode: 0, stdout: runningFixture, stderr: "")
        let running = await manager.status(label: label)
        XCTAssertEqual(running.runState, .running)
        XCTAssertEqual(runner.calls.last, MockRunner.Call(executable: "/bin/launchctl", arguments: ["print", "gui/501/\(label)"]))
    }

    func testInstallAndStartLintsWritesAndBootstraps() async throws {
        let label = ControlPaths.workerLabel
        try await manager.installAndStart(label: label, plistContent: "<plist/>")
        let plist = paths.launchAgentsDirectory.appendingPathComponent("\(label).plist")
        XCTAssertEqual(try String(contentsOf: plist, encoding: .utf8), "<plist/>")
        XCTAssertFalse(FileManager.default.fileExists(atPath: plist.path + ".tmp"))
        let names = runner.calls.map { ($0.executable.split(separator: "/").last.map(String.init) ?? "") + " " + ($0.arguments.first ?? "") }
        XCTAssertEqual(names, ["plutil -lint", "launchctl bootout", "launchctl bootstrap", "launchctl enable"])
        XCTAssertEqual(runner.calls[2].arguments, ["bootstrap", "gui/501", plist.path])
        XCTAssertEqual(runner.calls[3].arguments, ["enable", "gui/501/\(label)"])
    }

    func testInstallAndStartDoesNotInstallPlistThatFailsLint() async throws {
        let label = ControlPaths.playerLabel
        runner.results["plutil -lint"] = CommandOutput(exitCode: 1, stdout: "", stderr: "bad plist")
        do {
            try await manager.installAndStart(label: label, plistContent: "garbage")
            XCTFail("expected throw")
        } catch let error as ServiceManagerError {
            guard case .commandFailed = error else { return XCTFail("wrong error \(error)") }
        }
        XCTAssertFalse(FileManager.default.fileExists(
            atPath: paths.launchAgentsDirectory.appendingPathComponent("\(label).plist").path))
        XCTAssertFalse(runner.calls.contains { $0.arguments.first == "bootstrap" })
    }

    func testInstallAndStartRetriesBootstrapWhileOldProcessIsExiting() async throws {
        runner.busyBootstraps = 2
        try await manager.installAndStart(label: ControlPaths.playerLabel, plistContent: "<plist/>")
        XCTAssertEqual(runner.calls.filter { $0.arguments.first == "bootstrap" }.count, 3)
        XCTAssertEqual(runner.calls.last?.arguments.first, "enable")
    }

    func testInstallAndStartIgnoresFailingBootoutButFailsOnBootstrap() async throws {
        runner.results["launchctl bootout"] = CommandOutput(exitCode: 3, stdout: "", stderr: "No such process")
        try await manager.installAndStart(label: ControlPaths.playerLabel, plistContent: "<plist/>")
        runner.results["launchctl bootstrap"] = CommandOutput(exitCode: 5, stdout: "", stderr: "Bootstrap failed: 5: Input/output error")
        do {
            try await manager.installAndStart(label: ControlPaths.playerLabel, plistContent: "<plist/>")
            XCTFail("expected throw")
        } catch let error as ServiceManagerError {
            guard case .commandFailed(_, let code, _) = error else { return XCTFail("wrong error \(error)") }
            XCTAssertEqual(code, 5)
        }
    }

    func testInstallDisabledWritesPlistWithoutBootstrapping() async throws {
        let label = ControlPaths.workerLabel
        try await manager.installDisabled(label: label, plistContent: "<plist/>")
        XCTAssertTrue(FileManager.default.fileExists(
            atPath: paths.launchAgentsDirectory.appendingPathComponent("\(label).plist").path))
        XCTAssertFalse(runner.calls.contains { $0.arguments.first == "bootstrap" })
        XCTAssertTrue(runner.calls.contains { $0.arguments.first == "bootout" })
    }

    func testRestartUsesKickstartAndFallsBackToBootstrapWhenNotLoaded() async throws {
        let label = ControlPaths.playerLabel
        try await manager.restart(label: label)
        XCTAssertEqual(runner.calls.map(\.arguments), [["kickstart", "-k", "gui/501/\(label)"]])

        // Not loaded: kickstart fails, so the installed plist is bootstrapped instead.
        try FileManager.default.createDirectory(at: paths.launchAgentsDirectory, withIntermediateDirectories: true)
        let plist = paths.launchAgentsDirectory.appendingPathComponent("\(label).plist")
        try "<plist/>".write(to: plist, atomically: true, encoding: .utf8)
        runner.results["launchctl kickstart"] = CommandOutput(exitCode: 113, stdout: "", stderr: "Could not find service")
        try await manager.restart(label: label)
        XCTAssertEqual(runner.calls.suffix(2).map(\.arguments), [["bootstrap", "gui/501", plist.path], ["enable", "gui/501/\(label)"]])

        // Not loaded and not installed: surface the failure.
        try FileManager.default.removeItem(at: plist)
        do {
            try await manager.restart(label: label)
            XCTFail("expected throw")
        } catch let error as ServiceManagerError {
            guard case .notInstalled = error else { return XCTFail("wrong error \(error)") }
        }
    }

    func testStopBootsOutAndToleratesNotLoaded() async throws {
        let label = ControlPaths.playerLabel
        try await manager.stop(label: label)
        XCTAssertEqual(runner.calls.last?.arguments, ["bootout", "gui/501/\(label)"])
        runner.results["launchctl bootout"] = CommandOutput(exitCode: 3, stdout: "", stderr: "No such process")
        try await manager.stop(label: label)
        runner.results["launchctl bootout"] = CommandOutput(exitCode: 1, stdout: "", stderr: "denied")
        do {
            try await manager.stop(label: label)
            XCTFail("expected throw")
        } catch {}
    }

    func testMenuBarAutostartWritesAndRemovesControlPlist() async throws {
        let plist = paths.launchAgentsDirectory.appendingPathComponent("\(ControlPaths.controlLabel).plist")
        try await manager.setMenuBarAutostart(enabled: true)
        XCTAssertTrue(FileManager.default.fileExists(atPath: plist.path))

        let data = try Data(contentsOf: plist)
        let dict = try XCTUnwrap(PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any])
        XCTAssertEqual(dict["Label"] as? String, ControlPaths.controlLabel)
        XCTAssertEqual(dict["ProgramArguments"] as? [String],
                       [paths.controlAppBundleURL.appendingPathComponent("Contents/MacOS/VideowandApp").path, "--menubar"])
        XCTAssertEqual(dict["RunAtLoad"] as? Bool, true)
        XCTAssertEqual(dict["KeepAlive"] as? Bool, false)
        XCTAssertTrue(runner.calls.contains { $0.executable.hasSuffix("plutil") && $0.arguments.first == "-lint" })
        XCTAssertFalse(runner.calls.contains { $0.arguments.first == "bootstrap" }, "must not start a second app instance")

        try await manager.setMenuBarAutostart(enabled: false)
        XCTAssertFalse(FileManager.default.fileExists(atPath: plist.path))
        XCTAssertFalse(runner.calls.contains { $0.arguments.first == "bootout" }, "must not kill the running app")
        // Disabling twice is harmless.
        try await manager.setMenuBarAutostart(enabled: false)
    }

    private func pathsWithLegacy(player: URL, worker: URL) -> ControlPaths {
        ControlPaths(
            homeDirectory: paths.homeDirectory, binDirectory: paths.binDirectory,
            playerConfigURL: paths.playerConfigURL, workerConfigDir: paths.workerConfigDir,
            workerEnvURL: paths.workerEnvURL, workerAppURL: paths.workerAppURL,
            mediaDirectory: paths.mediaDirectory, launchAgentsDirectory: paths.launchAgentsDirectory,
            logsDirectory: paths.logsDirectory, installerLogURL: paths.installerLogURL,
            playerLogURL: paths.playerLogURL, workerLogURL: paths.workerLogURL,
            controlAppBundleURL: paths.controlAppBundleURL, controlSettingsURL: paths.controlSettingsURL,
            legacyPlayerBinURL: player, legacyWorkerBinURL: worker)
    }

    func testReconcileLegacyBinariesReportsReadOnlyPathsWithoutThrowing() async throws {
        let none = ServiceManager(paths: pathsWithLegacy(
            player: home.appendingPathComponent("absent/wall-player"),
            worker: home.appendingPathComponent("absent/wall-worker")), runner: runner, uid: 501).reconcileLegacyBinaries()
        XCTAssertEqual(none, .none)

        let writable = home.appendingPathComponent("writable", isDirectory: true)
        let readOnly = home.appendingPathComponent("readonly", isDirectory: true)
        try FileManager.default.createDirectory(at: writable, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: readOnly, withIntermediateDirectories: true)
        let removable = writable.appendingPathComponent("wall-player")
        let locked = readOnly.appendingPathComponent("wall-worker")
        try "x".write(to: removable, atomically: true, encoding: .utf8)
        try "x".write(to: locked, atomically: true, encoding: .utf8)

        let onlyRemovable = ServiceManager(paths: pathsWithLegacy(
            player: removable, worker: home.appendingPathComponent("absent/wall-worker")),
            runner: runner, uid: 501).reconcileLegacyBinaries()
        XCTAssertEqual(onlyRemovable, .removedAutomatically([removable]))
        XCTAssertFalse(FileManager.default.fileExists(atPath: removable.path))

        try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: readOnly.path)
        let result = ServiceManager(paths: pathsWithLegacy(
            player: home.appendingPathComponent("absent/wall-player"), worker: locked),
            runner: runner, uid: 501).reconcileLegacyBinaries()
        XCTAssertEqual(result, .requiresManualSudoCleanup([locked]))
        XCTAssertTrue(FileManager.default.fileExists(atPath: locked.path))
    }
}
