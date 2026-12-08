import XCTest
import CoreGraphics
@testable import WallPlayerCore

final class WallGeometryTests: XCTestCase {
    func testCropRects() {
        XCTAssertEqual(WallGeometry.cropRect(monitor: 0), CGRect(x: 0, y: 0, width: 1080, height: 1920))
        XCTAssertEqual(WallGeometry.cropRect(monitor: 1), CGRect(x: 1080, y: 0, width: 1080, height: 1920))
        XCTAssertEqual(WallGeometry.cropRect(monitor: 2), CGRect(x: 2160, y: 0, width: 1080, height: 1920))
    }

    func testTransformMapsCropOntoOutput() {
        for r in [Rotation.cw, .ccw] {
            for m in 0..<3 {
                let out = WallGeometry.cropRect(monitor: m).applying(WallGeometry.transform(for: r, monitor: m))
                XCTAssertEqual(out.integral, CGRect(x: 0, y: 0, width: 1920, height: 1080), "rotation \(r) monitor \(m)")
            }
        }
    }

    func testCwPutsTopOfPortraitOnRight() {
        // Top-centre of monitor 1 (portrait) lands on the right edge, vertically centred, for cw.
        let p = CGPoint(x: 1080 + 540, y: 1919).applying(WallGeometry.transform(for: .cw, monitor: 1))
        XCTAssertEqual(p.x, 1919, accuracy: 1)
        XCTAssertEqual(p.y, 540, accuracy: 1)
    }

    func testCcwPutsTopOfPortraitOnLeft() {
        let p = CGPoint(x: 540, y: 1919).applying(WallGeometry.transform(for: .ccw, monitor: 0))
        XCTAssertEqual(p.x, 0, accuracy: 1)
        XCTAssertEqual(p.y, 540, accuracy: 1)
    }
}
