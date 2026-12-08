import CoreVideo
import Foundation
import XCTest
@testable import WallPlayerCore

private final class FakeSink: FrameSink {
    struct Sent {
        let timecode: Int64
        let frameCount: Int
        let width: Int
        let height: Int
    }

    private let lock = NSLock()
    private var storage: [Sent] = []

    var sent: [Sent] {
        lock.lock(); defer { lock.unlock() }
        return storage
    }

    func send(frames: [CVPixelBuffer], timecode: Int64, fps: Int) {
        let first = frames.first
        let entry = Sent(
            timecode: timecode,
            frameCount: frames.count,
            width: first.map(CVPixelBufferGetWidth) ?? 0,
            height: first.map(CVPixelBufferGetHeight) ?? 0
        )
        lock.lock(); storage.append(entry); lock.unlock()
    }
}

final class PlaybackEngineTests: XCTestCase {
    private var temporaryDirectory: URL!
    private var engine: PlaybackEngine?
    private var sink: FakeSink!

    private static let fixturesDirectory = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()
        .appendingPathComponent("Fixtures", isDirectory: true)

    override func setUpWithError() throws {
        for name in ["ok_3s.mp4", "ok25_3s.mp4", "wrongsize.mp4", "broken.mp4"] {
            let path = Self.fixturesDirectory.appendingPathComponent(name).path
            if !FileManager.default.fileExists(atPath: path) {
                throw XCTSkip("Fixture \(name) missing; run: bash Tests/WallPlayerCoreTests/Fixtures/make-fixtures.sh")
            }
        }
        temporaryDirectory = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: temporaryDirectory, withIntermediateDirectories: true)
        sink = FakeSink()
    }

    override func tearDownWithError() throws {
        engine?.stop()
        engine = nil
        if let temporaryDirectory {
            try? FileManager.default.removeItem(at: temporaryDirectory)
        }
    }

    // MARK: - Tests

    func testPlaysFileAndSendsTriples() throws {
        let engine = try makeEngine(playlist: ["ok_3s.mp4"])
        engine.start()
        spin(seconds: 3)
        engine.stop()

        let sent = sink.sent
        XCTAssertEqual(Double(sent.count), 90, accuracy: 5)
        XCTAssertTrue(sent.allSatisfy { $0.frameCount == 3 })
        XCTAssertTrue(sent.allSatisfy { $0.width == 1920 && $0.height == 1080 })
        let stats = engine.stats
        XCTAssertEqual(stats.sent, sent.count)
        XCTAssertEqual(stats.skippedFiles, 0)
        XCTAssertGreaterThan(stats.sent - stats.repeated - stats.blackFrames, 60, "most ticks should carry new frames")
    }

    func testSingleEntryLoopsWithoutGap() throws {
        let engine = try makeEngine(playlist: ["ok_3s.mp4"])
        engine.start()
        spin(seconds: 1)
        let beforeLoop = engine.stats
        spin(seconds: 4)
        engine.stop()

        let stats = engine.stats
        XCTAssertEqual(stats.blackFrames, beforeLoop.blackFrames, "no black frames at the item boundary")
        let newFrames = (stats.sent - stats.repeated) - (beforeLoop.sent - beforeLoop.repeated)
        XCTAssertGreaterThan(newFrames, 105, "playback must continue across the loop (4 s at 30 fps)")
        XCTAssertLessThan(stats.repeated - beforeLoop.repeated, 15)
    }

    func testTimecodesStrictlyIncrease() throws {
        let engine = try makeEngine(playlist: ["ok_3s.mp4"])
        engine.start()
        spin(seconds: 1)
        engine.stop()

        let timecodes = sink.sent.map(\.timecode)
        XCTAssertGreaterThan(timecodes.count, 20)
        XCTAssertEqual(timecodes.first, 0)
        for (previous, next) in zip(timecodes, timecodes.dropFirst()) {
            XCTAssertLessThan(previous, next)
            XCTAssertEqual(next - previous, 333_333, accuracy: 1)
        }
    }

    func testSkipsWrongSizeAndBroken() throws {
        let engine = try makeEngine(playlist: ["wrongsize.mp4", "broken.mp4", "ok_3s.mp4"])
        engine.start()
        spin(seconds: 2)
        engine.stop()

        let stats = engine.stats
        XCTAssertEqual(stats.skippedFiles, 2)
        XCTAssertGreaterThan(stats.sent - stats.repeated - stats.blackFrames, 30, "frames from ok_3s must be sent")
        XCTAssertTrue(sink.sent.allSatisfy { $0.frameCount == 3 })
    }

    func testBlackWhenNothingPlayable() throws {
        let engine = try makeEngine(playlist: [])
        engine.start()
        spin(seconds: 1)
        let afterOneSecond = engine.stats
        XCTAssertGreaterThan(afterOneSecond.blackFrames, 20)
        XCTAssertEqual(afterOneSecond.blackFrames, afterOneSecond.sent)

        spin(seconds: 0.5)
        engine.stop()
        XCTAssertGreaterThan(engine.stats.sent, afterOneSecond.sent, "sending must continue")
        XCTAssertTrue(sink.sent.allSatisfy { $0.frameCount == 3 && $0.width == 1920 })
    }

    func testAllEntriesBrokenFallsBackToBlackWithoutSpinning() throws {
        let engine = try makeEngine(playlist: ["wrongsize.mp4", "broken.mp4"])
        engine.start()
        spin(seconds: 1.5)
        engine.stop()

        let stats = engine.stats
        XCTAssertEqual(stats.skippedFiles, 2, "unchanged bad files are counted once")
        XCTAssertEqual(stats.blackFrames, stats.sent)
        XCTAssertGreaterThan(stats.sent, 30)
    }

    func test25fpsSourceOutputsAt30() throws {
        let engine = try makeEngine(playlist: ["ok25_3s.mp4"])
        engine.start()
        spin(seconds: 3)
        engine.stop()

        let stats = engine.stats
        XCTAssertEqual(Double(stats.sent), 90, accuracy: 5)
        XCTAssertGreaterThan(stats.repeated, 0)
        XCTAssertGreaterThan(stats.sent - stats.repeated - stats.blackFrames, 50)
    }

    func testStopIsIdempotentAndStopsSending() throws {
        let engine = try makeEngine(playlist: ["ok_3s.mp4"])
        engine.start()
        engine.start()
        spin(seconds: 0.5)
        engine.stop()
        engine.stop()
        let countAfterStop = sink.sent.count
        spin(seconds: 0.3)
        XCTAssertEqual(sink.sent.count, countAfterStop)
    }

    // MARK: - Helpers

    private func makeEngine(playlist items: [String]) throws -> PlaybackEngine {
        let mediaDirectory = temporaryDirectory.appendingPathComponent("media", isDirectory: true)
        try FileManager.default.createDirectory(at: mediaDirectory, withIntermediateDirectories: true)
        for name in Set(items) {
            try FileManager.default.copyItem(
                at: Self.fixturesDirectory.appendingPathComponent(name),
                to: mediaDirectory.appendingPathComponent(name)
            )
        }
        let document: [String: Any] = ["items": items, "playNow": NSNull(), "revision": 1]
        let data = try JSONSerialization.data(withJSONObject: document)
        try data.write(to: mediaDirectory.appendingPathComponent("playlist.json"))

        let config = PlayerConfig(mediaDir: mediaDirectory.path)
        let engine = PlaybackEngine(
            config: config,
            playlist: Playlist(config: config),
            slicer: FrameSlicer(rotations: config.rotations),
            sink: sink
        )
        self.engine = engine
        return engine
    }

    private func spin(seconds: TimeInterval) {
        RunLoop.current.run(until: Date().addingTimeInterval(seconds))
    }
}
