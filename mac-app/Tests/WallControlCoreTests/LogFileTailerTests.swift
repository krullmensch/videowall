import XCTest
@testable import WallControlCore

final class LogFileTailerTests: XCTestCase {
    private var directory: URL!
    private var logURL: URL!

    override func setUpWithError() throws {
        directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("LogFileTailerTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        logURL = directory.appendingPathComponent("wall-player.log")
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: directory)
    }

    private func append(_ text: String) throws {
        if !FileManager.default.fileExists(atPath: logURL.path) {
            FileManager.default.createFile(atPath: logURL.path, contents: nil)
        }
        let handle = try FileHandle(forWritingTo: logURL)
        defer { try? handle.close() }
        try handle.seekToEnd()
        try handle.write(contentsOf: Data(text.utf8))
    }

    func testReadsIncrementallyAndResetsOffsetOnTruncation() throws {
        let tailer = LogFileTailer()
        XCTAssertEqual(tailer.readNewLines(from: logURL), [], "missing file is not an error")

        try append("one\ntwo\n")
        XCTAssertEqual(tailer.readNewLines(from: logURL), ["one", "two"])
        XCTAssertEqual(tailer.readNewLines(from: logURL), [], "nothing new, nothing returned")

        try append("three\n")
        XCTAssertEqual(tailer.readNewLines(from: logURL), ["three"])

        try append("par")
        XCTAssertEqual(tailer.readNewLines(from: logURL), [], "unterminated line is held back")
        try append("tial\n")
        XCTAssertEqual(tailer.readNewLines(from: logURL), ["partial"])

        // Truncated in place (same inode, smaller size): read cleanly from offset 0.
        let handle = try FileHandle(forWritingTo: logURL)
        try handle.truncate(atOffset: 0)
        try handle.write(contentsOf: Data("fresh\n".utf8))
        try handle.close()
        XCTAssertEqual(tailer.readNewLines(from: logURL), ["fresh"])
        XCTAssertEqual(tailer.readNewLines(from: logURL), [])
    }

    func testResetsWhenFileIsReplacedByLargerFile() throws {
        let tailer = LogFileTailer()
        try append("old\n")
        XCTAssertEqual(tailer.readNewLines(from: logURL), ["old"])

        // Rotation: new inode that is already bigger than the stored offset.
        try FileManager.default.removeItem(at: logURL)
        try append("new-1\nnew-2\nnew-3\n")
        XCTAssertEqual(tailer.readNewLines(from: logURL), ["new-1", "new-2", "new-3"])
    }

    func testLargeBacklogOnFirstReadStartsNearTheEnd() throws {
        let tailer = LogFileTailer(initialBacklogBytes: 64)
        var text = ""
        for i in 0..<100 { text += "line-\(i)\n" }
        try append(text)
        let lines = tailer.readNewLines(from: logURL)
        XCTAssertEqual(lines.last, "line-99")
        XCTAssertLessThan(lines.count, 20)
        XCTAssertFalse(lines.contains("ine-93"), "a cut-off first line must be dropped")
        XCTAssertTrue(lines.allSatisfy { $0.hasPrefix("line-") })
    }

    func testRedactsSecretsBeforeReturningLines() throws {
        let tailer = LogFileTailer(redactor: SecretRedactor(secrets: ["sekret-token-123"]))
        try append("auth failed with sekret-token-123\nAuthorization: Bearer abcdef\n")
        let lines = tailer.readNewLines(from: logURL)
        XCTAssertEqual(lines.count, 2)
        XCTAssertFalse(lines.joined().contains("sekret-token-123"))
        XCTAssertFalse(lines.joined().contains("abcdef"))

        tailer.updateRedactor(SecretRedactor(secrets: ["later-secret"]))
        try append("x later-secret y\n")
        XCTAssertEqual(tailer.readNewLines(from: logURL), ["x \(SecretRedactor.placeholder) y"])
    }

    func testParsesPlayerJsonStatsLineWithoutEmittingAsError() throws {
        let stats = #"{"blackFrames":0,"current":"error_clip.mp4","maxSliceMs":1.25,"repeated":2,"sent":300,"skippedFiles":1,"t":"2026-12-17T10:00:00Z"}"#
        let warning = "wall-player: WARNING built without NDI SDK, frames are discarded (NullSink)"
        try append(stats + "\n" + warning + "\nwall-player: stopped\n")

        let lines = LogFileTailer().readNewLines(from: logURL)
        XCTAssertEqual(lines.count, 3)

        let parsed = try XCTUnwrap(PlayerStatsLine.parse(lines[0]))
        XCTAssertEqual(parsed, PlayerStatsLine(t: "2026-12-17T10:00:00Z", sent: 300, repeated: 2, skippedFiles: 1,
                                               blackFrames: 0, maxSliceMs: 1.25, current: "error_clip.mp4"))
        XCTAssertNil(PlayerStatsLine.parse(warning))

        // "error" inside the clip name must not turn the periodic stats line into an error.
        XCTAssertNil(LogFileTailer.level(for: lines[0]), "stats lines are noise")
        XCTAssertEqual(LogFileTailer.level(for: lines[1]), .warning)
        XCTAssertEqual(LogFileTailer.level(for: lines[2]), .raw)
        XCTAssertEqual(LogFileTailer.level(for: "wall-player: could not load fallbackImage at /x"), .error)
        XCTAssertEqual(LogFileTailer.level(for: "Fehler beim Rendern"), .error)
    }
}
