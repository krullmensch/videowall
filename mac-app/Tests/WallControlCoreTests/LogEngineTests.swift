import XCTest
@testable import WallControlCore

final class LogEngineTests: XCTestCase {
    private var dir: URL!
    private var logURL: URL { dir.appendingPathComponent("Logs/wall-installer.log") }

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("le-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }
    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: dir) }

    func testCapsRawBufferAt5000Entries() {
        let engine = LogEngine(installerLogURL: logURL)
        for i in 0..<5_100 { engine.appendRaw(source: .worker, line: "line \(i)") }
        let raw = engine.rawEntries()
        XCTAssertEqual(raw.count, 5_000)
        XCTAssertEqual(raw.first?.message, "line 100")
        XCTAssertEqual(raw.last?.message, "line 5099")
    }

    func testRawFilteringBySourceAndCaseInsensitiveSearch() {
        let engine = LogEngine(installerLogURL: logURL)
        engine.appendRaw(source: .player, line: "NDI sender started")
        engine.appendRaw(source: .worker, line: "heartbeat ok")
        engine.appendRaw(source: .worker, line: "ndi missing")
        XCTAssertEqual(engine.rawEntries(source: .worker).count, 2)
        XCTAssertEqual(engine.rawEntries(search: "ndi").map(\.message), ["NDI sender started", "ndi missing"])
        XCTAssertEqual(engine.rawEntries(source: .worker, search: "NDI").map(\.message), ["ndi missing"])
        XCTAssertTrue(engine.rawEntries().allSatisfy { $0.level == .raw })
    }

    func testCompactEntriesKeepStepIDAndFilterBySource() {
        let engine = LogEngine(installerLogURL: logURL)
        engine.appendCompact(source: .installer, level: .info, stepID: "build", message: "Baue Player")
        engine.appendCompact(source: .system, level: .warning, message: "Warnung")
        XCTAssertEqual(engine.compactEntries().count, 2)
        let installer = engine.compactEntries(source: .installer)
        XCTAssertEqual(installer.map(\.stepID), ["build"])
        XCTAssertEqual(installer.first?.message, "Baue Player")
        XCTAssertTrue(engine.rawEntries().isEmpty)
    }

    func testPersistsRedactedInstallerLogAndRotatesOver5MB() throws {
        let engine = LogEngine(installerLogURL: logURL,
                               redactor: SecretRedactor(secrets: ["abc+def/123=="]))
        engine.startNewInstallerRun(header: "Run 1 token=abc+def/123==")
        engine.appendCompact(source: .installer, level: .info, stepID: "env", message: "using abc+def/123==")
        engine.appendRaw(source: .installer, stepID: "env", line: "WALL_DEVICE_TOKEN=plain")
        engine.appendRaw(source: .player, line: "player noise must not land in installer log")

        var text = try String(contentsOf: logURL, encoding: .utf8)
        XCTAssertTrue(text.contains("Run 1 token=***REDACTED***"))
        XCTAssertTrue(text.contains("using ***REDACTED***"))
        XCTAssertTrue(text.contains("WALL_DEVICE_TOKEN=***REDACTED***"))
        XCTAssertFalse(text.contains("abc+def/123=="))
        XCTAssertFalse(text.contains("=plain"))
        XCTAssertFalse(text.contains("player noise"))

        let chunk = String(repeating: "x", count: 1_000)
        for i in 0..<6_000 { engine.appendRaw(source: .installer, line: "\(i) \(chunk)") }

        let rotated = logURL.appendingPathExtension("1")
        XCTAssertTrue(FileManager.default.fileExists(atPath: rotated.path))
        let size = try XCTUnwrap(FileManager.default.attributesOfItem(atPath: logURL.path)[.size] as? Int)
        XCTAssertLessThanOrEqual(size, 5_000_000)
        XCTAssertGreaterThan(size, 0)
        text = try String(contentsOf: logURL, encoding: .utf8)
        XCTAssertTrue(text.contains("5999 "), "newest line must be in the live log")
    }

    func testStartNewInstallerRunClearsInstallerEntriesAndKeepsOthers() {
        let engine = LogEngine(installerLogURL: logURL)
        engine.appendCompact(source: .installer, level: .info, message: "old")
        engine.appendRaw(source: .installer, line: "old raw")
        engine.appendRaw(source: .player, line: "keep")
        engine.startNewInstallerRun(header: "Run 2")
        XCTAssertTrue(engine.compactEntries(source: .installer).isEmpty)
        XCTAssertEqual(engine.rawEntries().map(\.message), ["keep"])
    }

    func testDiagnosticReportNeverContainsRawSecret() throws {
        let engine = LogEngine(installerLogURL: logURL)
        engine.appendCompact(source: .installer, level: .info, message: "token is late+secret/1==")
        engine.appendRaw(source: .worker, line: "curl -H 'Authorization: Bearer abc123' --device-token=hunter2")
        // Secret becomes known only after the entry was logged.
        engine.updateRedactor(SecretRedactor(secrets: ["late+secret/1=="]))
        let report = engine.diagnosticReport(systemHeader: "macOS 14 WALL_DEVICE_TOKEN=hdr late+secret/1==")
        for secret in ["late+secret/1==", "abc123", "hunter2", "=hdr"] {
            XCTAssertFalse(report.contains(secret), "leaked \(secret)")
        }
        XCTAssertTrue(report.contains("***REDACTED***"))
        XCTAssertTrue(report.contains("macOS 14"))
        XCTAssertFalse(engine.compactEntries().map(\.message).joined().contains("late+secret/1=="))
    }
}
