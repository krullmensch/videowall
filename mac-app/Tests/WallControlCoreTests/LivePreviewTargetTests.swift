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
}
