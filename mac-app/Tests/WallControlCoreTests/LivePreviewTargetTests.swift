import XCTest
@testable import WallControlCore

final class LivePreviewTargetTests: XCTestCase {
    private let media = URL(fileURLWithPath: "/tmp/WallMedia", isDirectory: true)
    private let now = Date(timeIntervalSince1970: 1_000_000)

    private func telemetry(file: String? = "clip.mp4", position: Double = 10, age: TimeInterval? = 2,
                           calibration: Bool = false, fresh: Bool = true) -> PlayerTelemetry {
        PlayerTelemetry(currentFile: file, positionSeconds: position, ndiActive: true, sinkKind: .ndi,
                        calibrationActive: calibration, sent: 0, repeated: 0, skippedFiles: 0, blackFrames: 0,
                        isFresh: fresh, updatedAt: age.map { now.addingTimeInterval(-$0) })
    }

    private func resolve(_ player: PlayerTelemetry?, exists: Bool = true) -> LivePreviewTarget {
        LivePreviewTarget.resolve(player: player, mediaDirectory: media, now: now, fileExists: { _ in exists })
    }

    func testVideoAtPositionPlusStatusAge() {
        XCTAssertEqual(resolve(telemetry()), .video(url: media.appendingPathComponent("clip.mp4"), position: 12))
    }

    func testStillWithoutAPlayableVideo() {
        XCTAssertEqual(resolve(nil), .still(isStale: false), "no status")
        XCTAssertEqual(resolve(telemetry(calibration: true)), .still(isStale: false), "calibration")
        XCTAssertEqual(resolve(telemetry(file: nil)), .still(isStale: false), "idle or fallback image")
        XCTAssertEqual(resolve(telemetry(file: "")), .still(isStale: false), "empty name")
        XCTAssertEqual(resolve(telemetry(file: "a/..")), .still(isStale: false), "parent directory")
        XCTAssertEqual(resolve(telemetry(), exists: false), .still(isStale: false), "file missing")
    }

    func testStaleStatus() {
        XCTAssertEqual(resolve(telemetry(age: 31)), .still(isStale: true), "old by `now`")
        XCTAssertEqual(resolve(telemetry(fresh: false)), .still(isStale: true), "already marked stale")
        XCTAssertEqual(resolve(telemetry(age: nil)), .still(isStale: true), "no timestamp")
    }

    func testOnlyTheFileNameInTheMediaDirectoryCounts() {
        var asked: [URL] = []
        let target = LivePreviewTarget.resolve(
            player: telemetry(file: "../../etc/clip.mp4"), mediaDirectory: media, now: now,
            fileExists: { asked.append($0); return true })
        XCTAssertEqual(target, .video(url: media.appendingPathComponent("clip.mp4"), position: 12))
        XCTAssertEqual(asked, [media.appendingPathComponent("clip.mp4")])
    }

    /// Same five cases as `apps/web/test/livePlayback.test.ts`.
    func testCorrectedTime() {
        let cases: [(current: Double, expected: Double, duration: Double, result: Double?)] = [
            (10, 10.8, 30, nil),
            (10, 11.2, 30, 11.2),
            (30, 0.5, 30, 0.5),
            (30, 31, 30, nil),
            (20, 40, 30, 30),
        ]
        for c in cases {
            XCTAssertEqual(LivePreviewTarget.correctedTime(current: c.current, expected: c.expected, duration: c.duration),
                           c.result, "current \(c.current), expected \(c.expected), duration \(c.duration)")
        }
    }

    // MARK: - Loading

    private let clipA = URL(fileURLWithPath: "/tmp/WallMedia/a.mp4")
    private let clipB = URL(fileURLWithPath: "/tmp/WallMedia/b.mp4")

    func testLoadsOncePerFile() {
        var loader = LivePreviewLoader()
        XCTAssertEqual(loader.step(url: clipA, state: .loading, now: now), .init(load: true, showsStill: false))
        XCTAssertEqual(loader.step(url: clipA, state: .loading, now: now), .init(load: false, showsStill: false))
        XCTAssertEqual(loader.step(url: clipA, state: .ready, now: now + 60), .init(load: false, showsStill: false))
        XCTAssertEqual(loader.step(url: clipB, state: .ready, now: now + 61), .init(load: true, showsStill: false))
    }

    func testRetriesAFailedVideoAfterADelayAndKeepsTheStillImageMeanwhile() {
        var loader = LivePreviewLoader()
        let delay = LivePreviewLoader.retryDelaySeconds
        XCTAssertGreaterThanOrEqual(delay, 5)
        _ = loader.step(url: clipA, state: .loading, now: now)
        XCTAssertEqual(loader.step(url: clipA, state: .failed, now: now), .init(load: false, showsStill: true))
        XCTAssertEqual(loader.step(url: clipA, state: .failed, now: now + delay - 1), .init(load: false, showsStill: true))
        XCTAssertEqual(loader.step(url: clipA, state: .failed, now: now + delay), .init(load: true, showsStill: true))
        // The new attempt shows nothing until it works, and waits the full delay again if it does not.
        XCTAssertEqual(loader.step(url: clipA, state: .loading, now: now + delay), .init(load: false, showsStill: true))
        XCTAssertEqual(loader.step(url: clipA, state: .failed, now: now + delay + 1), .init(load: false, showsStill: true))
        XCTAssertEqual(loader.step(url: clipA, state: .failed, now: now + 2 * delay), .init(load: false, showsStill: true))
        XCTAssertEqual(loader.step(url: clipA, state: .failed, now: now + 2 * delay + 1), .init(load: true, showsStill: true))
        XCTAssertEqual(loader.step(url: clipA, state: .ready, now: now + 2 * delay + 2), .init(load: false, showsStill: false))
    }

    func testAnotherFileIsLoadedAtOnceAfterAFailure() {
        var loader = LivePreviewLoader()
        _ = loader.step(url: clipA, state: .loading, now: now)
        _ = loader.step(url: clipA, state: .failed, now: now)
        XCTAssertEqual(loader.step(url: clipB, state: .failed, now: now + 1), .init(load: true, showsStill: false))
    }
}
