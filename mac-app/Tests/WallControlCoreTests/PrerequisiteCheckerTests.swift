import XCTest
@testable import WallControlCore

/// Answers every command through a handler; a thrown `executableNotFound` mimics a missing tool.
private final class ScriptedRunner: ProcessRunning, @unchecked Sendable {
    typealias Handler = @Sendable (String, [String]) throws -> CommandOutput
    private let lock = NSLock()
    private var recorded: [String] = []
    private let handler: Handler

    init(handler: @escaping Handler) { self.handler = handler }

    func run(executable: String, arguments: [String], workingDirectory: URL?, environment: [String: String],
             onLine: (@Sendable (ProcessStream, String) -> Void)?) async throws -> CommandOutput {
        record(([executable] + arguments).joined(separator: " "))
        return try handler(executable, arguments)
    }

    private func record(_ command: String) {
        lock.lock(); defer { lock.unlock() }
        recorded.append(command)
    }
}

/// Hides the machine-wide NDI SDK so results never depend on what is installed on the test host.
private final class IsolatedFileManager: FileManager, @unchecked Sendable {
    override func fileExists(atPath path: String) -> Bool {
        if path.hasPrefix("/Library/NDI SDK for Apple") { return false }
        return super.fileExists(atPath: path)
    }
}

private func ok(_ stdout: String = "") -> CommandOutput { CommandOutput(exitCode: 0, stdout: stdout, stderr: "") }

private let pmsetOutput = """
System-wide power settings:
Currently in use:
 standby              0
 Sleep On Power Button 1
 hibernatemode        0
 disksleep            10
 sleep                0 (sleep prevented by coreaudiod)
 displaysleep         0
"""

/// A fully equipped Intel Mac mini; `overrides` replaces individual commands (key: tool name + first argument).
private func machine(_ overrides: [String: Result<CommandOutput, ProcessRunnerError>] = [:]) -> ScriptedRunner.Handler {
    { executable, arguments in
        let tool = executable.split(separator: "/").last.map(String.init) ?? executable
        let key = ([executable] + arguments.prefix(1)).joined(separator: " ")
        let shortKey = ([tool] + arguments.prefix(1)).joined(separator: " ")
        if let result = overrides[key] ?? overrides[shortKey] { return try result.get() }
        switch (executable, arguments.first ?? "") {
        case ("/usr/bin/sw_vers", _): return ok("14.6.1\n")
        case ("/usr/bin/uname", _): return ok("x86_64\n")
        case ("/usr/bin/xcode-select", _): return ok("/Library/Developer/CommandLineTools\n")
        case ("/opt/homebrew/bin/brew", _): throw ProcessRunnerError.executableNotFound(executable)
        case ("/usr/local/bin/brew", "--version"): return ok("Homebrew 4.4.0\n")
        case ("node", "-v"): return ok("v20.11.1\n")
        case ("pnpm", "-v"): return ok("9.12.0\n")
        case ("ffmpeg", "-version"): return ok("ffmpeg version 7.1\n")
        case ("ffprobe", "-version"): return ok("ffprobe version 7.1\n")
        case ("/usr/bin/pmset", "-g"): return ok(pmsetOutput)
        default: throw ProcessRunnerError.executableNotFound(executable)
        }
    }
}

final class PrerequisiteCheckerTests: XCTestCase {
    private var tmp: URL!

    override func setUpWithError() throws {
        tmp = FileManager.default.temporaryDirectory
            .appendingPathComponent("PrerequisiteCheckerTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: tmp)
    }

    private func makeNDISDK() throws -> URL {
        let sdk = tmp.appendingPathComponent("NDI SDK", isDirectory: true)
        let include = sdk.appendingPathComponent("include", isDirectory: true)
        try FileManager.default.createDirectory(at: include, withIntermediateDirectories: true)
        try Data("// header".utf8).write(to: include.appendingPathComponent("Processing.NDI.Lib.h"))
        return sdk
    }

    func testDetectsHomebrewNodeVersionFfmpegAndNdiSdk() async throws {
        let sdk = try makeNDISDK()
        let checker = PrerequisiteChecker(processRunner: ScriptedRunner(handler: machine()),
                                          fileManager: IsolatedFileManager(),
                                          environment: ["NDI_SDK_DIR": sdk.path])
        let report = await checker.checkAll()

        XCTAssertEqual(report.macOSVersion, "14.6.1")
        XCTAssertTrue(report.macOSSupported)
        XCTAssertEqual(report.architecture, "x86_64")
        XCTAssertTrue(report.xcodeCLTPresent)
        XCTAssertEqual(report.homebrewPath, "/usr/local/bin/brew")
        XCTAssertEqual(report.nodeVersion, "v20.11.1")
        XCTAssertEqual(report.nodeMajor, 20)
        XCTAssertEqual(report.pnpmVersion, "9.12.0")
        XCTAssertTrue(report.ffmpegPresent)
        XCTAssertTrue(report.ffprobePresent)
        XCTAssertEqual(report.ndiSDKPath, sdk.path)
        XCTAssertEqual(checker.brewMissingTools, [])
    }

    func testReportsMissingToolsAndNdiWithoutThrowing() async {
        let checker = PrerequisiteChecker(
            processRunner: ScriptedRunner(handler: machine([
                "pnpm -v": .failure(.executableNotFound("pnpm")),
                "ffprobe -version": .failure(.executableNotFound("ffprobe")),
                "/usr/bin/xcode-select -p": .success(CommandOutput(exitCode: 2, stdout: "", stderr: "error: unable to get active developer directory")),
            ])),
            fileManager: IsolatedFileManager(), environment: [:])
        let report = await checker.checkAll()

        XCTAssertNil(report.pnpmVersion)
        XCTAssertTrue(report.ffmpegPresent)
        XCTAssertFalse(report.ffprobePresent)
        XCTAssertFalse(report.xcodeCLTPresent)
        XCTAssertNil(report.ndiSDKPath)
        XCTAssertEqual(checker.brewMissingTools, ["pnpm", "ffmpeg"])
    }

    func testMissingHomebrewIsReportedAsNil() async {
        let checker = PrerequisiteChecker(
            processRunner: ScriptedRunner(handler: machine(["/usr/local/bin/brew --version": .failure(.executableNotFound("brew"))])),
            fileManager: IsolatedFileManager(), environment: [:])
        let report = await checker.checkAll()
        XCTAssertNil(report.homebrewPath)
    }

    func testFlagsNodeBelow20AsUnsupported() async {
        let checker = PrerequisiteChecker(
            processRunner: ScriptedRunner(handler: machine(["node -v": .success(ok("v18.19.0\n"))])),
            fileManager: IsolatedFileManager(), environment: [:])
        let report = await checker.checkAll()

        XCTAssertEqual(report.nodeVersion, "v18.19.0")
        XCTAssertEqual(report.nodeMajor, 18)
        XCTAssertEqual(checker.brewMissingTools, ["node"])

        let missingNode = PrerequisiteChecker(
            processRunner: ScriptedRunner(handler: machine(["node -v": .failure(.executableNotFound("node"))])),
            fileManager: IsolatedFileManager(), environment: [:])
        let noNode = await missingNode.checkAll()
        XCTAssertNil(noNode.nodeVersion)
        XCTAssertNil(noNode.nodeMajor)
        XCTAssertEqual(missingNode.brewMissingTools, ["node"])
    }

    func testFlagsMacOSBelow14AsUnsupported() async {
        let checker = PrerequisiteChecker(
            processRunner: ScriptedRunner(handler: machine(["/usr/bin/sw_vers -productVersion": .success(ok("13.6.7\n"))])),
            fileManager: IsolatedFileManager(), environment: [:])
        let report = await checker.checkAll()
        XCTAssertEqual(report.macOSVersion, "13.6.7")
        XCTAssertFalse(report.macOSSupported)
    }

    func testParsesPmsetKioskStatusWithoutBlocking() async {
        let checker = PrerequisiteChecker(processRunner: ScriptedRunner(handler: machine()),
                                          fileManager: IsolatedFileManager(), environment: [:])
        let report = await checker.checkAll()
        let kiosk = try? XCTUnwrap(report.kiosk)
        XCTAssertEqual(kiosk?.sleepZero, true)
        XCTAssertEqual(kiosk?.displaySleepZero, true)
        XCTAssertEqual(kiosk?.diskSleepZero, false)
        XCTAssertEqual(kiosk?.rawOutput, pmsetOutput)

        // A failing pmset never blocks or fails the check; the kiosk part is simply unknown.
        let failing = PrerequisiteChecker(
            processRunner: ScriptedRunner(handler: machine(["/usr/bin/pmset -g": .failure(.launchFailed("denied"))])),
            fileManager: IsolatedFileManager(), environment: [:])
        let failingReport = await failing.checkAll()
        XCTAssertNil(failingReport.kiosk)
        XCTAssertEqual(failingReport.nodeMajor, 20)
        XCTAssertEqual(failingReport.homebrewPath, "/usr/local/bin/brew")
    }
}
