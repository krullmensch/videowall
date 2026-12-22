import CoreGraphics
import CoreVideo
import Foundation
import ImageIO
import UniformTypeIdentifiers
import XCTest
@testable import WallPlayerCore

private final class RecordingTickSource: TickSource {
    private let inner = DispatchTickSource()
    private let lock = NSLock()
    private var history: [Int] = []

    var startedFpsHistory: [Int] {
        lock.lock(); defer { lock.unlock() }
        return history
    }

    func start(fps: Int, handler: @escaping (_ tickIndex: Int64) -> Void) {
        lock.lock()
        history.append(fps)
        lock.unlock()
        inner.start(fps: fps, handler: handler)
    }

    func stop() {
        inner.stop()
    }
}

private final class FakeSink: FrameSink {
    struct Sent {
        let timecode: Int64
        let frameCount: Int
        let width: Int
        let height: Int
    }

    private let lock = NSLock()
    private var storage: [Sent] = []
    private var latest: [CVPixelBuffer] = []

    /// Frames of the most recent `send`.
    var latestFrames: [CVPixelBuffer] {
        lock.lock(); defer { lock.unlock() }
        return latest
    }

    var sent: [Sent] {
        lock.lock(); defer { lock.unlock() }
        return storage
    }

    /// Makes `send` as slow as a real network output.
    var sendDelay: TimeInterval = 0

    func send(frames: [CVPixelBuffer], timecode: Int64, fps: Int) {
        if sendDelay > 0 { Thread.sleep(forTimeInterval: sendDelay) }
        let first = frames.first
        let entry = Sent(
            timecode: timecode,
            frameCount: frames.count,
            width: first.map(CVPixelBufferGetWidth) ?? 0,
            height: first.map(CVPixelBufferGetHeight) ?? 0
        )
        lock.lock(); storage.append(entry); latest = frames; lock.unlock()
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

    func testCalibrationModeSendsPatternAndCapturePreviewJPEG() throws {
        let mediaDirectory = temporaryDirectory.appendingPathComponent("media", isDirectory: true)
        try FileManager.default.createDirectory(at: mediaDirectory, withIntermediateDirectories: true)
        try writePlaylistJSON(
            to: mediaDirectory,
            document: [
                "items": [],
                "playNow": NSNull(),
                "revision": 1,
                "calibration": ["active": true, "bezelPx": 99]
            ]
        )

        let config = PlayerConfig(mediaDir: mediaDirectory.path)
        let engine = PlaybackEngine(
            config: config,
            playlist: Playlist(config: config),
            slicer: FrameSlicer(rotations: config.rotations),
            sink: sink
        )
        self.engine = engine

        engine.start()
        spin(seconds: 0.4)
        let jpegData = try XCTUnwrap(engine.capturePreviewJPEG(maxWidth: 640))
        let stats = engine.stats
        engine.stop()

        XCTAssertTrue(stats.calibrationActive)
        XCTAssertFalse(stats.ndiActive)
        XCTAssertNil(stats.currentFile)
        XCTAssertEqual(stats.positionSeconds, 0)
        XCTAssertEqual(stats.blackFrames, 0)
        XCTAssertGreaterThan(stats.sent, 5)
        XCTAssertTrue(sink.sent.allSatisfy { $0.frameCount == 3 && $0.width == 1920 && $0.height == 1080 })

        // Verify valid JPEG of expected scaled dimensions (640 x 379)
        XCTAssertEqual(Array(jpegData.prefix(2)), [0xFF, 0xD8])
        let source = try XCTUnwrap(CGImageSourceCreateWithData(jpegData as CFData, nil))
        let image = try XCTUnwrap(CGImageSourceCreateImageAtIndex(source, 0, nil))
        XCTAssertEqual(image.width, 640)
        XCTAssertEqual(image.height, 379)
    }

    func testFallbackImageUsedWhenNothingPlayable() throws {
        let mediaDirectory = temporaryDirectory.appendingPathComponent("media", isDirectory: true)
        try FileManager.default.createDirectory(at: mediaDirectory, withIntermediateDirectories: true)
        try writeSolidGreenPNG(to: mediaDirectory.appendingPathComponent("standby.png"), width: 1600, height: 900)
        try writePlaylistJSON(
            to: mediaDirectory,
            document: ["items": [], "playNow": NSNull(), "revision": 1]
        )

        let config = PlayerConfig(mediaDir: mediaDirectory.path, fallbackImage: "standby.png")
        let engine = PlaybackEngine(
            config: config,
            playlist: Playlist(config: config),
            slicer: FrameSlicer(rotations: config.rotations),
            sink: sink
        )
        self.engine = engine

        engine.start()
        spin(seconds: 0.4)
        let preview = engine.capturePreviewJPEG()
        let stats = engine.stats
        engine.stop()

        XCTAssertGreaterThan(stats.sent, 5)
        XCTAssertEqual(stats.blackFrames, 0)
        XCTAssertNil(stats.currentFile)
        XCTAssertNotNil(preview)
    }

    func testDynamicRotationsAndFpsReloadLive() throws {
        let mediaDirectory = temporaryDirectory.appendingPathComponent("media", isDirectory: true)
        try FileManager.default.createDirectory(at: mediaDirectory, withIntermediateDirectories: true)
        try FileManager.default.copyItem(
            at: Self.fixturesDirectory.appendingPathComponent("ok_3s.mp4"),
            to: mediaDirectory.appendingPathComponent("ok_3s.mp4")
        )
        try writePlaylistJSON(
            to: mediaDirectory,
            document: ["items": ["ok_3s.mp4"], "playNow": NSNull(), "revision": 1]
        )

        let config = PlayerConfig(mediaDir: mediaDirectory.path, rotations: [.cw, .cw, .cw], fps: 30)
        let slicer = FrameSlicer(rotations: config.rotations)
        let tickSource = RecordingTickSource()
        let engine = PlaybackEngine(
            config: config,
            playlist: Playlist(config: config),
            slicer: slicer,
            sink: sink,
            clock: tickSource
        )
        self.engine = engine

        engine.start()
        spin(seconds: 0.3)
        XCTAssertEqual(tickSource.startedFpsHistory, [30])
        XCTAssertEqual(slicer.currentRotations, [.cw, .cw, .cw])

        // Update playlist with new rotations and fps; poll runs every <= 1.0s.
        try writePlaylistJSON(
            to: mediaDirectory,
            document: [
                "items": ["ok_3s.mp4"],
                "playNow": NSNull(),
                "revision": 2,
                "rotations": ["ccw", "cw", "ccw"],
                "fps": 25
            ]
        )
        spin(seconds: 1.5)
        engine.stop()

        XCTAssertEqual(slicer.currentRotations, [.ccw, .cw, .ccw])
        XCTAssertEqual(tickSource.startedFpsHistory, [30, 25])
    }

    func testImmediatePlayNowInterruptsCurrentVideo() throws {
        let mediaDirectory = temporaryDirectory.appendingPathComponent("media", isDirectory: true)
        try FileManager.default.createDirectory(at: mediaDirectory, withIntermediateDirectories: true)
        try FileManager.default.copyItem(
            at: Self.fixturesDirectory.appendingPathComponent("ok_3s.mp4"),
            to: mediaDirectory.appendingPathComponent("first.mp4")
        )
        try FileManager.default.copyItem(
            at: Self.fixturesDirectory.appendingPathComponent("ok25_3s.mp4"),
            to: mediaDirectory.appendingPathComponent("second.mp4")
        )
        try writePlaylistJSON(
            to: mediaDirectory,
            document: ["items": ["first.mp4", "second.mp4"], "playNow": NSNull(), "revision": 1]
        )

        let config = PlayerConfig(mediaDir: mediaDirectory.path)
        let engine = PlaybackEngine(
            config: config,
            playlist: Playlist(config: config),
            slicer: FrameSlicer(rotations: config.rotations),
            sink: sink
        )
        self.engine = engine

        engine.start()
        spin(seconds: 0.5)
        let before = engine.stats
        XCTAssertEqual(before.currentFile, "first.mp4")
        XCTAssertGreaterThan(before.positionSeconds, 0)
        XCTAssertNotNil(engine.capturePreviewJPEG())

        try writePlaylistJSON(
            to: mediaDirectory,
            document: ["items": ["first.mp4", "second.mp4"], "playNow": "second.mp4", "revision": 2]
        )
        spin(seconds: 1.4)
        let after = engine.stats
        engine.stop()

        XCTAssertEqual(after.currentFile, "second.mp4")
    }

    // MARK: - Item changes

    /// Records the current file at every `onItemChange`.
    private final class ChangeLog: @unchecked Sendable {
        private let lock = NSLock()
        private var storage: [String?] = []

        var files: [String?] {
            lock.lock(); defer { lock.unlock() }
            return storage
        }

        /// Reads the stats after the engine has left its queue, like `main.swift` does.
        func observe(_ engine: PlaybackEngine) {
            engine.onItemChange = { [weak self, weak engine] in
                DispatchQueue.main.async {
                    guard let self, let engine else { return }
                    let file = engine.stats.currentFile
                    self.lock.lock(); self.storage.append(file); self.lock.unlock()
                }
            }
        }
    }

    func testOnItemChangeFiresAtStartAndForEveryRepeatOfASingleTitle() throws {
        let engine = try makeEngine(playlist: ["ok_3s.mp4"])
        let log = ChangeLog()
        log.observe(engine)

        engine.start()
        spin(seconds: 1.5)
        XCTAssertEqual(log.files, ["ok_3s.mp4"], "once at the start, not on every tick")
        spin(seconds: 6)
        engine.stop()

        XCTAssertEqual(log.files, ["ok_3s.mp4", "ok_3s.mp4", "ok_3s.mp4"])
    }

    /// The player advances on its own, often while the sink is still sending. The status written for a change
    /// must name the new title, not the one the tick started with.
    func testOnItemChangeNamesTheNewTitleWhenTheSinkIsSlow() throws {
        let engine = try makeEngine(playlist: ["ok_3s.mp4", "ok25_3s.mp4"])
        sink.sendDelay = 0.025
        let log = ChangeLog()
        log.observe(engine)

        engine.start()
        spin(seconds: 13.5)
        engine.stop()

        let files = log.files
        XCTAssertGreaterThanOrEqual(files.count, 5, "\(files)")
        let alternating = files.indices.map { $0.isMultiple(of: 2) ? "ok_3s.mp4" : "ok25_3s.mp4" }
        XCTAssertEqual(files, alternating)
    }

    func testOnItemChangeFiresOnTitleSwitchAndOnGoingIdle() throws {
        let engine = try makeEngine(playlist: ["ok_3s.mp4", "ok25_3s.mp4"])
        let mediaDirectory = temporaryDirectory.appendingPathComponent("media", isDirectory: true)
        let log = ChangeLog()
        log.observe(engine)

        engine.start()
        spin(seconds: 4)
        XCTAssertEqual(log.files, ["ok_3s.mp4", "ok25_3s.mp4"])
        try writePlaylistJSON(
            to: mediaDirectory,
            document: ["items": [], "playNow": NSNull(), "revision": 2,
                       "calibration": ["active": true, "bezelPx": 99]]
        )
        spin(seconds: 4)
        engine.stop()

        XCTAssertEqual(log.files, ["ok_3s.mp4", "ok25_3s.mp4", nil])
    }

    func testOnItemChangeFiresOnceWhenNothingIsPlayable() throws {
        let engine = try makeEngine(playlist: [])
        let log = ChangeLog()
        log.observe(engine)

        engine.start()
        spin(seconds: 1)
        engine.stop()

        XCTAssertEqual(log.files, [nil])
    }

    // MARK: - Progress bar

    func testProgressBarShowsWhilePlayingAndFollowsSwitch() throws {
        let mediaDirectory = try makeMediaDirectory(playing: "ok_3s.mp4", laufzeitbalken: nil)
        let engine = makeEngine(mediaDirectory: mediaDirectory)

        engine.start()
        spin(seconds: 1.6)
        let barShown = edgeIsWhite(sink.latestFrames)
        let before = engine.stats.positionSeconds
        XCTAssertGreaterThan(before, 1.0)

        try writePlaylistJSON(
            to: mediaDirectory,
            document: ["items": ["ok_3s.mp4"], "playNow": NSNull(), "revision": 2, "laufzeitbalken": false]
        )
        let deadline = Date().addingTimeInterval(1.2)
        while edgeIsWhite(sink.latestFrames) && Date() < deadline {
            spin(seconds: 0.05)
        }
        let barGone = !edgeIsWhite(sink.latestFrames)
        let after = engine.stats.positionSeconds
        engine.stop()

        XCTAssertTrue(barShown, "monitor 1 edge is white after about half the first third of the video")
        XCTAssertTrue(barGone, "bar disappears within 2 s of the switch")
        XCTAssertGreaterThan(after, before, "position keeps running instead of jumping to 0")
    }

    func testProgressBarOffFromTheStartDrawsNothing() throws {
        let mediaDirectory = try makeMediaDirectory(playing: "ok_3s.mp4", laufzeitbalken: false)
        let engine = makeEngine(mediaDirectory: mediaDirectory)

        engine.start()
        spin(seconds: 1.6)
        let white = edgeIsWhite(sink.latestFrames)
        engine.stop()

        XCTAssertFalse(white)
    }

    func testNoProgressBarOnFallbackImage() throws {
        let mediaDirectory = temporaryDirectory.appendingPathComponent("media", isDirectory: true)
        try FileManager.default.createDirectory(at: mediaDirectory, withIntermediateDirectories: true)
        try writeSolidGreenPNG(to: mediaDirectory.appendingPathComponent("standby.png"), width: 1600, height: 900)
        try writePlaylistJSON(to: mediaDirectory, document: ["items": [], "playNow": NSNull(), "revision": 1])
        let config = PlayerConfig(mediaDir: mediaDirectory.path, fallbackImage: "standby.png")
        let engine = PlaybackEngine(
            config: config,
            playlist: Playlist(config: config),
            slicer: FrameSlicer(rotations: config.rotations),
            sink: sink
        )
        self.engine = engine

        engine.start()
        spin(seconds: 0.4)
        let frames = sink.latestFrames
        engine.stop()

        XCTAssertEqual(frames.count, 3)
        XCTAssertFalse(edgeIsWhite(frames))
        XCTAssertEqual(edgeSamples(frames), edgeSamples(try FrameSlicer(rotations: config.rotations).slice(
            try XCTUnwrap(CalibrationPattern.loadFallbackImage(at: mediaDirectory.appendingPathComponent("standby.png")))
        )))
    }

    func testNoProgressBarDuringCalibration() throws {
        let mediaDirectory = try makeMediaDirectory(playing: "ok_3s.mp4", laufzeitbalken: nil)
        try writePlaylistJSON(
            to: mediaDirectory,
            document: [
                "items": ["ok_3s.mp4"], "playNow": NSNull(), "revision": 2,
                "calibration": ["active": true, "bezelPx": 99]
            ]
        )
        let engine = makeEngine(mediaDirectory: mediaDirectory)

        engine.start()
        spin(seconds: 1.0)
        let frames = sink.latestFrames
        engine.stop()

        let rotations = PlayerConfig(mediaDir: mediaDirectory.path).rotations
        let pattern = CalibrationPattern.makeBuffer(bezelPx: 99, rotations: rotations)
        let expected = try FrameSlicer(rotations: rotations).slice(pattern)
        XCTAssertEqual(frames.count, 3)
        XCTAssertEqual(edgeSamples(frames), edgeSamples(expected))
    }

    // MARK: - Helpers

    private func makeMediaDirectory(playing name: String, laufzeitbalken: Bool?) throws -> URL {
        let mediaDirectory = temporaryDirectory.appendingPathComponent("media", isDirectory: true)
        try FileManager.default.createDirectory(at: mediaDirectory, withIntermediateDirectories: true)
        try FileManager.default.copyItem(
            at: Self.fixturesDirectory.appendingPathComponent(name),
            to: mediaDirectory.appendingPathComponent(name)
        )
        var document: [String: Any] = ["items": [name], "playNow": NSNull(), "revision": 1]
        if let laufzeitbalken { document["laufzeitbalken"] = laufzeitbalken }
        try writePlaylistJSON(to: mediaDirectory, document: document)
        return mediaDirectory
    }

    private func makeEngine(mediaDirectory: URL) -> PlaybackEngine {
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

    /// Output rows sampled along the left edge column (default rotation is `.cw`: physical bottom is on the left).
    private static let edgeRows = [100, 300, 540, 800, 1000]

    private func edgeSamples(_ frames: [CVPixelBuffer]) -> [[UInt8]] {
        frames.flatMap { frame -> [[UInt8]] in
            CVPixelBufferLockBaseAddress(frame, .readOnly)
            defer { CVPixelBufferUnlockBaseAddress(frame, .readOnly) }
            let base = CVPixelBufferGetBaseAddress(frame)!.assumingMemoryBound(to: UInt8.self)
            let bytesPerRow = CVPixelBufferGetBytesPerRow(frame)
            return Self.edgeRows.map { row in
                let offset = row * bytesPerRow + 2 * 4
                return [base[offset], base[offset + 1], base[offset + 2]]
            }
        }
    }

    /// True when monitor 1's physical bottom edge is white at every sampled row.
    private func edgeIsWhite(_ frames: [CVPixelBuffer]) -> Bool {
        guard let first = frames.first else { return false }
        return edgeSamples([first]).allSatisfy { $0.allSatisfy { $0 > 245 } }
    }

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

    private func writePlaylistJSON(to mediaDirectory: URL, document: [String: Any]) throws {
        let data = try JSONSerialization.data(withJSONObject: document)
        try data.write(to: mediaDirectory.appendingPathComponent("playlist.json"), options: .atomic)
    }

    private func writeSolidGreenPNG(to url: URL, width: Int, height: Int) throws {
        let bytesPerRow = width * 4
        var data = [UInt8](repeating: 0, count: height * bytesPerRow)
        for index in stride(from: 0, to: data.count, by: 4) {
            data[index + 1] = 255
            data[index + 3] = 255
        }
        let provider = try XCTUnwrap(CGDataProvider(data: Data(data) as CFData))
        let cgImage = try XCTUnwrap(CGImage(
            width: width,
            height: height,
            bitsPerComponent: 8,
            bitsPerPixel: 32,
            bytesPerRow: bytesPerRow,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
            provider: provider,
            decode: nil,
            shouldInterpolate: false,
            intent: .defaultIntent
        ))
        let dest = try XCTUnwrap(CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(dest, cgImage, nil)
        XCTAssertTrue(CGImageDestinationFinalize(dest))
    }
}
