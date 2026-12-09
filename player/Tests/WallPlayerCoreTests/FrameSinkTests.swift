import CoreVideo
import XCTest
@testable import WallPlayerCore

final class FrameSinkTests: XCTestCase {
    func testNullSinkCountsCallsWithoutRequiringFrames() {
        let sink = NullSink()
        let frameSink: FrameSink = sink
        XCTAssertFalse(frameSink.isNDIActive)
        XCTAssertEqual(sink.sentCount, 0)

        frameSink.send(frames: [], timecode: 0, fps: 30)
        frameSink.send(frames: [], timecode: 1, fps: 30)

        XCTAssertEqual(sink.sentCount, 2)
    }
}
