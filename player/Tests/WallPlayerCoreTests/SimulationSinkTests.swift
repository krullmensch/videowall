import CoreGraphics
import CoreVideo
import XCTest
@testable import WallPlayerCore

final class SimulationSinkTests: XCTestCase {
    func testSimulationWinsOverNdiAndNullSink() {
        XCTAssertEqual(SinkKind.select(simulation: true, ndiAvailable: true), .simulation)
        XCTAssertEqual(SinkKind.select(simulation: true, ndiAvailable: false), .simulation)
        XCTAssertEqual(SinkKind.select(simulation: false, ndiAvailable: true), .ndi)
        XCTAssertEqual(SinkKind.select(simulation: false, ndiAvailable: false), .null)
    }

    func testSinksReportTheirKind() {
        let simulation: FrameSink = SimulationSink(rotations: { [.cw, .cw, .cw] }, present: { _ in })
        XCTAssertEqual(simulation.kind, .simulation)
        XCTAssertTrue(simulation.isNDIActive)
        XCTAssertEqual((NullSink() as FrameSink).kind, .null)
        XCTAssertEqual(SinkKind.simulation.rawValue, "simulation")
    }

    func testLayoutRotatesOutputsBackToUprightPortraitMonitorsSideBySide() {
        XCTAssertEqual(SimulationLayout.canvasSize, CGSize(width: 3 * 1080 + 2 * SimulationLayout.gap, height: 1920))
        // Portrait top-left ends up at output top-right for cw and at output bottom-left for ccw.
        XCTAssertEqual(CGPoint(x: 1920, y: 1080).applying(SimulationLayout.transform(for: .cw, monitor: 0)),
                       CGPoint(x: 0, y: 1920))
        XCTAssertEqual(CGPoint.zero.applying(SimulationLayout.transform(for: .ccw, monitor: 0)),
                       CGPoint(x: 0, y: 1920))
        let output = CGRect(origin: .zero, size: WallGeometry.outputSize)
        for rotation in [Rotation.cw, .ccw] {
            for monitor in 0..<3 {
                XCTAssertEqual(output.applying(SimulationLayout.transform(for: rotation, monitor: monitor)),
                               CGRect(x: CGFloat(monitor) * (1080 + SimulationLayout.gap), y: 0,
                                      width: 1080, height: 1920))
            }
        }
    }

    /// End to end through the slicer: a marker at the top left of each wall slice shows up at the
    /// top left of the same monitor, whatever the rotation.
    func testPresentedImageShowsTheWallUpright() throws {
        let rotations: [Rotation] = [.cw, .ccw, .cw]
        let wall = try makeBuffer(width: 3240, height: 1920)
        for monitor in 0..<3 {
            fill(wall, x: monitor * 1080, y: 0, width: 200, height: 200, bgra: marker(monitor))
        }
        let frames = try FrameSlicer(rotations: rotations).slice(wall)

        let presented = expectation(description: "presented")
        var image: CGImage?
        let sink = SimulationSink(rotations: { rotations }, present: {
            image = $0
            presented.fulfill()
        })
        sink.send(frames: frames, timecode: 0, fps: 30)
        wait(for: [presented], timeout: 10)

        let result = try XCTUnwrap(image)
        XCTAssertEqual(CGFloat(result.width), (SimulationLayout.canvasSize.width * SimulationSink.scale).rounded())
        XCTAssertEqual(CGFloat(result.height), SimulationLayout.canvasSize.height * SimulationSink.scale)
        for monitor in 0..<3 {
            let left = Int(CGFloat(monitor) * (1080 + SimulationLayout.gap) * SimulationSink.scale)
            let top = pixel(result, x: left + 20, y: 20)
            let expected = marker(monitor)
            XCTAssertEqual(top, [expected[2], expected[1], expected[0]], "monitor \(monitor)")
            XCTAssertEqual(pixel(result, x: left + 20, y: result.height - 20), [0, 0, 0], "monitor \(monitor) bottom")
        }
    }

    func testSendDoesNotBlockAndDropsDisplayFrames() throws {
        let frames = try (0..<3).map { _ in try makeBuffer(width: 1920, height: 1080) }
        let gate = DispatchSemaphore(value: 0)
        let lock = NSLock()
        var presented = 0
        let sink = SimulationSink(rotations: { [.cw, .cw, .cw] }, present: { _ in
            lock.lock(); presented += 1; lock.unlock()
            gate.wait()
        })

        let started = Date()
        for index in 0..<100 { sink.send(frames: frames, timecode: Int64(index), fps: 30) }
        XCTAssertLessThan(Date().timeIntervalSince(started), 1)

        for _ in 0..<100 { gate.signal() }
        sink.waitUntilIdle()
        lock.lock(); defer { lock.unlock() }
        XCTAssertGreaterThanOrEqual(presented, 1)
        XCTAssertLessThanOrEqual(presented, 2)
    }

    private func marker(_ monitor: Int) -> [UInt8] {
        var bgra: [UInt8] = [0, 0, 0, 255]
        bgra[monitor] = 255
        return bgra
    }

    private func makeBuffer(width: Int, height: Int) throws -> CVPixelBuffer {
        var buffer: CVPixelBuffer?
        let attributes = [kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any]()] as CFDictionary
        CVPixelBufferCreate(kCFAllocatorDefault, width, height, kCVPixelFormatType_32BGRA, attributes, &buffer)
        let result = try XCTUnwrap(buffer)
        fill(result, x: 0, y: 0, width: width, height: height, bgra: [0, 0, 0, 255])
        return result
    }

    /// `y` counts from the top row.
    private func fill(_ buffer: CVPixelBuffer, x: Int, y: Int, width: Int, height: Int, bgra: [UInt8]) {
        CVPixelBufferLockBaseAddress(buffer, [])
        defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
        let stride = CVPixelBufferGetBytesPerRow(buffer)
        let base = CVPixelBufferGetBaseAddress(buffer)!.assumingMemoryBound(to: UInt8.self)
        for row in y..<(y + height) {
            for column in x..<(x + width) {
                for channel in 0..<4 { base[row * stride + column * 4 + channel] = bgra[channel] }
            }
        }
    }

    /// RGB of a CGImage pixel, `y` counting from the top.
    private func pixel(_ image: CGImage, x: Int, y: Int) -> [UInt8] {
        var data = [UInt8](repeating: 0, count: image.width * image.height * 4)
        let context = CGContext(data: &data, width: image.width, height: image.height, bitsPerComponent: 8,
                                bytesPerRow: image.width * 4, space: image.colorSpace!,
                                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        let offset = (y * image.width + x) * 4
        return Array(data[offset..<(offset + 3)])
    }
}
