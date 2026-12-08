import CoreImage
import CoreVideo
import XCTest
@testable import WallPlayerCore

final class FrameSlicerTests: XCTestCase {
    func testEachOutputHasItsMonitorColor() throws {
        let outputs = try FrameSlicer(rotations: [.cw, .cw, .cw]).slice(makeWallFrame())
        let expected = [
            (red: 255, green: 0, blue: 0),
            (red: 0, green: 255, blue: 0),
            (red: 0, green: 0, blue: 255)
        ]

        for (index, output) in outputs.enumerated() {
            let pixel = try readPixel(output, x: 960, y: 540)
            XCTAssertEqual(pixel.red, expected[index].red, accuracy: 2)
            XCTAssertEqual(pixel.green, expected[index].green, accuracy: 2)
            XCTAssertEqual(pixel.blue, expected[index].blue, accuracy: 2)
        }
    }

    func testCwPutsTopMarkerOnRight() throws {
        let outputs = try FrameSlicer(rotations: [.cw, .cw, .cw]).slice(makeWallFrame())
        XCTAssertEqual(try readPixel(outputs[1], x: 1900, y: 540).red, 255, accuracy: 2)
        XCTAssertEqual(try readPixel(outputs[1], x: 1900, y: 540).green, 255, accuracy: 2)
        XCTAssertEqual(try readPixel(outputs[1], x: 1900, y: 540).blue, 255, accuracy: 2)

        let left = try readPixel(outputs[1], x: 20, y: 540)
        XCTAssertEqual(left.red, 0, accuracy: 2)
        XCTAssertEqual(left.green, 255, accuracy: 2)
        XCTAssertEqual(left.blue, 0, accuracy: 2)
    }

    func testCcwPutsTopMarkerOnLeft() throws {
        let outputs = try FrameSlicer(rotations: [.ccw, .ccw, .ccw]).slice(makeWallFrame())
        let left = try readPixel(outputs[1], x: 20, y: 540)
        XCTAssertEqual(left.red, 255, accuracy: 2)
        XCTAssertEqual(left.green, 255, accuracy: 2)
        XCTAssertEqual(left.blue, 255, accuracy: 2)
    }

    func testRejectsWrongSize() throws {
        let source = try makePixelBuffer(width: 1920, height: 1080)
        XCTAssertThrowsError(try FrameSlicer(rotations: [.cw, .cw, .cw]).slice(source)) { error in
            XCTAssertEqual(error as? FrameSlicerError, .wrongSourceSize(width: 1920, height: 1080))
        }
    }

    func testOutputSizes() throws {
        let outputs = try FrameSlicer(rotations: [.cw, .cw, .cw]).slice(makeWallFrame())
        XCTAssertEqual(outputs.count, 3)
        for output in outputs {
            XCTAssertEqual(CVPixelBufferGetWidth(output), 1920)
            XCTAssertEqual(CVPixelBufferGetHeight(output), 1080)
            XCTAssertEqual(CVPixelBufferGetPixelFormatType(output), kCVPixelFormatType_32BGRA)
        }
    }

    func testCIImageMapsMemoryTopRowToTopImageY() throws {
        let source = try makeWallFrame()
        let image = CIImage(cvPixelBuffer: source)
        XCTAssertEqual(image.extent.minY, 0)
        XCTAssertEqual(image.extent.maxY, 1920)

        let context = CIContext(options: [.workingColorSpace: NSNull(), .outputColorSpace: NSNull()])
        let rendered = try makePixelBuffer(width: 3240, height: 1920)
        context.render(image, to: rendered, bounds: CGRect(x: 0, y: 0, width: 3240, height: 1920), colorSpace: nil)
        let topInMemory = try readRawPixel(rendered, x: 50, memoryRow: 0)
        let bottomInMemory = try readRawPixel(rendered, x: 50, memoryRow: 1919)
        XCTAssertEqual(topInMemory.red, 255, accuracy: 2)
        XCTAssertEqual(topInMemory.green, 255, accuracy: 2)
        XCTAssertEqual(topInMemory.blue, 255, accuracy: 2)
        XCTAssertEqual(bottomInMemory.red, 255, accuracy: 2)
        XCTAssertEqual(bottomInMemory.green, 0, accuracy: 2)
        XCTAssertEqual(bottomInMemory.blue, 0, accuracy: 2)
    }

    private func makeWallFrame() throws -> CVPixelBuffer {
        let buffer = try makePixelBuffer(width: 3240, height: 1920)
        CVPixelBufferLockBaseAddress(buffer, [])
        defer { CVPixelBufferUnlockBaseAddress(buffer, []) }

        let base = CVPixelBufferGetBaseAddress(buffer)!.assumingMemoryBound(to: UInt8.self)
        let bytesPerRow = CVPixelBufferGetBytesPerRow(buffer)
        for memoryRow in 0..<1920 {
            for x in 0..<3240 {
                let offset = memoryRow * bytesPerRow + x * 4
                let color: (blue: UInt8, green: UInt8, red: UInt8)
                switch x / 1080 {
                case 0: color = (0, 0, 255)
                case 1: color = (0, 255, 0)
                default: color = (255, 0, 0)
                }
                if memoryRow < 100 {
                    base[offset] = 255
                    base[offset + 1] = 255
                    base[offset + 2] = 255
                } else {
                    base[offset] = color.blue
                    base[offset + 1] = color.green
                    base[offset + 2] = color.red
                }
                base[offset + 3] = 255
            }
        }
        return buffer
    }

    private func makePixelBuffer(width: Int, height: Int) throws -> CVPixelBuffer {
        var buffer: CVPixelBuffer?
        let attributes: [String: Any] = [
            kCVPixelBufferIOSurfacePropertiesKey as String: [:],
            kCVPixelBufferMetalCompatibilityKey as String: true
        ]
        let status = CVPixelBufferCreate(
            kCFAllocatorDefault,
            width,
            height,
            kCVPixelFormatType_32BGRA,
            attributes as CFDictionary,
            &buffer
        )
        guard status == kCVReturnSuccess, let buffer else {
            throw NSError(domain: "FrameSlicerTests", code: Int(status))
        }
        return buffer
    }

    private func readPixel(_ buffer: CVPixelBuffer, x: Int, y: Int) throws -> (red: Int, green: Int, blue: Int) {
        // Test coordinates use CoreImage's bottom-left origin; CVPixelBuffer memory rows start at the top.
        let memoryRow = 1079 - y
        return try readRawPixel(buffer, x: x, memoryRow: memoryRow)
    }

    private func readRawPixel(_ buffer: CVPixelBuffer, x: Int, memoryRow: Int) throws -> (red: Int, green: Int, blue: Int) {
        CVPixelBufferLockBaseAddress(buffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
        let base = CVPixelBufferGetBaseAddress(buffer)!.assumingMemoryBound(to: UInt8.self)
        let offset = memoryRow * CVPixelBufferGetBytesPerRow(buffer) + x * 4
        return (Int(base[offset + 2]), Int(base[offset + 1]), Int(base[offset]))
    }
}
