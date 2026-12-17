import XCTest
@testable import WallControlCore

private final class LineBox: @unchecked Sendable {
    private let lock = NSLock()
    private var items: [(ProcessStream, String)] = []
    func add(_ stream: ProcessStream, _ line: String) { lock.lock(); items.append((stream, line)); lock.unlock() }
    func lines(_ stream: ProcessStream) -> [String] {
        lock.lock(); defer { lock.unlock() }
        return items.filter { $0.0 == stream }.map { $0.1 }
    }
}

final class ProcessRunnerTests: XCTestCase {
    func testStreamsStdoutAndStderrAndCapturesExitCode() async throws {
        let box = LineBox()
        let runner = LiveProcessRunner()
        let out = try await runner.run(
            executable: "/bin/sh",
            arguments: ["-c", "echo one; echo err1 >&2; printf 'two\\r\\n'; echo err2 >&2; printf 'tail'; exit 3"],
            workingDirectory: nil,
            environment: [:],
            onLine: { stream, line in box.add(stream, line) }
        )
        XCTAssertEqual(out.exitCode, 3)
        XCTAssertEqual(out.stdout, "one\ntwo\r\ntail")
        XCTAssertEqual(out.stderr, "err1\nerr2\n")
        XCTAssertEqual(box.lines(.stdout), ["one", "two", "tail"])
        XCTAssertEqual(box.lines(.stderr), ["err1", "err2"])
    }

    func testInjectsHomebrewAndUsrLocalIntoPath() async throws {
        let out = try await LiveProcessRunner().run(
            executable: "/bin/sh", arguments: ["-c", "echo \"$PATH\"; echo \"$FOO\""],
            workingDirectory: nil, environment: ["PATH": "/nonsense", "FOO": "bar"], onLine: nil)
        let lines = out.stdout.split(separator: "\n").map(String.init)
        XCTAssertEqual(lines.first, "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin")
        XCTAssertEqual(lines.last, "bar")
    }

    func testRunsInWorkingDirectoryAndResolvesBareExecutableName() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("pr-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let out = try await LiveProcessRunner().run(
            executable: "pwd", arguments: [], workingDirectory: dir, environment: [:], onLine: nil)
        XCTAssertEqual(out.exitCode, 0)
        XCTAssertEqual(URL(fileURLWithPath: out.stdout.trimmingCharacters(in: .whitespacesAndNewlines)).resolvingSymlinksInPath().path,
                       dir.resolvingSymlinksInPath().path)
    }

    func testMissingExecutableThrows() async {
        do {
            _ = try await LiveProcessRunner().run(
                executable: "/definitely/not/here", arguments: [], workingDirectory: nil, environment: [:], onLine: nil)
            XCTFail("expected throw")
        } catch {
            // expected
        }
    }

    func testCancellationTerminatesChildProcess() async throws {
        let marker = "30.4217"
        let runner = LiveProcessRunner()
        let task = Task {
            try await runner.run(executable: "/bin/sleep", arguments: [marker],
                                 workingDirectory: nil, environment: [:], onLine: nil)
        }
        try await Task.sleep(nanoseconds: 400_000_000)
        let started = Date()
        task.cancel()
        do {
            _ = try await task.value
            XCTFail("expected CancellationError")
        } catch is CancellationError {
            // expected
        }
        XCTAssertLessThan(Date().timeIntervalSince(started), 3.0)

        let probe = try await runner.run(executable: "/usr/bin/pgrep", arguments: ["-f", "sleep \(marker)"],
                                         workingDirectory: nil, environment: [:], onLine: nil)
        XCTAssertEqual(probe.exitCode, 1, "child still alive: \(probe.stdout)")
    }

    func testAlreadyCancelledTaskNeverLaunchesChild() async throws {
        let marker = "31.7731"
        let runner = LiveProcessRunner()
        let task = Task {
            while !Task.isCancelled { await Task.yield() }
            return try await runner.run(executable: "/bin/sleep", arguments: [marker],
                                        workingDirectory: nil, environment: [:], onLine: nil)
        }
        task.cancel()
        do { _ = try await task.value; XCTFail("expected CancellationError") } catch is CancellationError {}
        let probe = try await runner.run(executable: "/usr/bin/pgrep", arguments: ["-f", "sleep \(marker)"],
                                         workingDirectory: nil, environment: [:], onLine: nil)
        XCTAssertEqual(probe.exitCode, 1)
    }

    /// A backgrounded grandchild keeps the pipes open after the child exits; the run must not hang.
    func testReturnsPromptlyWhenGrandchildHoldsPipesOpen() async throws {
        let started = Date()
        let out = try await LiveProcessRunner().run(
            executable: "/bin/sh", arguments: ["-c", "sleep 3.1234 & echo hi"],
            workingDirectory: nil, environment: [:], onLine: nil)
        defer { killStray("sleep 3.1234") }
        XCTAssertEqual(out.stdout, "hi\n")
        XCTAssertEqual(out.exitCode, 0)
        XCTAssertLessThan(Date().timeIntervalSince(started), 2.5)
    }

    /// SIGTERM only reaches `sh`; the `sleep` grandchild keeps the pipes open. Cancel must still return fast.
    func testCancellationReturnsPromptlyWhenGrandchildSurvives() async throws {
        let runner = LiveProcessRunner()
        let task = Task {
            try await runner.run(executable: "/bin/sh", arguments: ["-c", "sleep 30.5555; true"],
                                 workingDirectory: nil, environment: [:], onLine: nil)
        }
        defer { killStray("sleep 30.5555") }
        try await Task.sleep(nanoseconds: 400_000_000)
        let started = Date()
        task.cancel()
        do { _ = try await task.value; XCTFail("expected CancellationError") } catch is CancellationError {}
        XCTAssertLessThan(Date().timeIntervalSince(started), 3.0)
    }

    func testDoesNotLeakFileDescriptorsAcrossRepeatedRuns() async throws {
        let runner = LiveProcessRunner()
        for _ in 0..<5 {
            _ = try await runner.run(executable: "/usr/bin/true", arguments: [], workingDirectory: nil, environment: [:], onLine: nil)
        }
        let before = try openFdCount()
        for _ in 0..<100 {
            let out = try await runner.run(executable: "/usr/bin/true", arguments: [], workingDirectory: nil, environment: [:], onLine: nil)
            XCTAssertEqual(out.exitCode, 0)
        }
        let after = try openFdCount()
        XCTAssertLessThanOrEqual(after - before, 8, "fd count grew from \(before) to \(after)")
    }

    private func openFdCount() throws -> Int {
        try FileManager.default.contentsOfDirectory(atPath: "/dev/fd").count
    }

    private func killStray(_ pattern: String) {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/pkill")
        p.arguments = ["-f", pattern]
        try? p.run()
        p.waitUntilExit()
    }
}
