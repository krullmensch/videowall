import CoreGraphics
import CoreImage
import CoreVideo
import ImageIO
import UniformTypeIdentifiers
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

    func testSetRotationsUpdatesLiveSlicing() throws {
        let wall = try makeWallFrame()
        let slicer = FrameSlicer(rotations: [.cw, .cw, .cw])
        XCTAssertEqual(slicer.currentRotations, [.cw, .cw, .cw])

        let cwOutputs = try slicer.slice(wall)
        let cwRight = try readPixel(cwOutputs[1], x: 1900, y: 540)
        XCTAssertEqual(cwRight.red, 255, accuracy: 2)
        XCTAssertEqual(cwRight.green, 255, accuracy: 2)
        XCTAssertEqual(cwRight.blue, 255, accuracy: 2)

        slicer.setRotations([.ccw, .ccw, .ccw])
        XCTAssertEqual(slicer.currentRotations, [.ccw, .ccw, .ccw])

        let ccwOutputs = try slicer.slice(wall)
        let ccwLeft = try readPixel(ccwOutputs[1], x: 20, y: 540)
        XCTAssertEqual(ccwLeft.red, 255, accuracy: 2)
        XCTAssertEqual(ccwLeft.green, 255, accuracy: 2)
        XCTAssertEqual(ccwLeft.blue, 255, accuracy: 2)
    }

    func testCalibrationPatternOrientationAndBorders() throws {
        let buffer = CalibrationPattern.makeBuffer(bezelPx: 99, rotations: [.cw, .ccw, .cw])
        XCTAssertEqual(CVPixelBufferGetWidth(buffer), 3240)
        XCTAssertEqual(CVPixelBufferGetHeight(buffer), 1920)
        XCTAssertEqual(CVPixelBufferGetPixelFormatType(buffer), kCVPixelFormatType_32BGRA)

        // Monitor borders: Red (0), Green (1), Blue (2)
        let mon0Border = try readRawPixel(buffer, x: 50, memoryRow: 6)
        XCTAssertGreaterThan(mon0Border.red, 220)
        XCTAssertLessThan(mon0Border.green, 60)

        let mon1Border = try readRawPixel(buffer, x: 1130, memoryRow: 6)
        XCTAssertGreaterThan(mon1Border.green, 220)
        XCTAssertLessThan(mon1Border.red, 60)

        let mon2Border = try readRawPixel(buffer, x: 2210, memoryRow: 6)
        XCTAssertGreaterThan(mon2Border.blue, 220)
        XCTAssertLessThan(mon2Border.red, 70)

        // Upward arrow near physical top (memoryRow ~ 94 corresponds to y ~ 1825).
        let arrowTop = try readRawPixel(buffer, x: 540, memoryRow: 94)
        XCTAssertGreaterThan(arrowTop.red, 230)
        XCTAssertGreaterThan(arrowTop.green, 230)
        XCTAssertGreaterThan(arrowTop.blue, 230)

        // After slicing: .cw puts physical top on right, .ccw puts physical top on left.
        let sliced = try FrameSlicer(rotations: [.cw, .ccw, .cw]).slice(buffer)
        let cwRight = try readPixel(sliced[0], x: 1825, y: 540)
        XCTAssertGreaterThan(cwRight.red, 230)
        XCTAssertGreaterThan(cwRight.green, 230)
        XCTAssertGreaterThan(cwRight.blue, 230)

        let ccwLeft = try readPixel(sliced[1], x: 94, y: 540)
        XCTAssertGreaterThan(ccwLeft.red, 230)
        XCTAssertGreaterThan(ccwLeft.green, 230)
        XCTAssertGreaterThan(ccwLeft.blue, 230)
    }

    func testLoadFallbackImageAspectFillAndOrientation() throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let imageURL = tempDir.appendingPathComponent("fallback.png")
        try writeTopRedBottomBluePNG(to: imageURL, width: 1600, height: 900)

        let buffer = try XCTUnwrap(CalibrationPattern.loadFallbackImage(at: imageURL))
        XCTAssertEqual(CVPixelBufferGetWidth(buffer), 3240)
        XCTAssertEqual(CVPixelBufferGetHeight(buffer), 1920)
        XCTAssertEqual(CVPixelBufferGetPixelFormatType(buffer), kCVPixelFormatType_32BGRA)

        // Top in memory is red, bottom in memory is blue.
        let top = try readRawPixel(buffer, x: 1620, memoryRow: 100)
        XCTAssertGreaterThan(top.red, 220)
        XCTAssertLessThan(top.blue, 30)

        let bottom = try readRawPixel(buffer, x: 1620, memoryRow: 1820)
        XCTAssertGreaterThan(bottom.blue, 220)
        XCTAssertLessThan(bottom.red, 30)

        XCTAssertNil(CalibrationPattern.loadFallbackImage(at: tempDir.appendingPathComponent("missing.png")))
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

    private func writeTopRedBottomBluePNG(to url: URL, width: Int, height: Int) throws {
        let bytesPerRow = width * 4
        var data = [UInt8](repeating: 255, count: height * bytesPerRow)
        for row in 0..<height {
            let isTop = row < height / 2
            for col in 0..<width {
                let idx = row * bytesPerRow + col * 4
                data[idx] = isTop ? 255 : 0       // R
                data[idx + 1] = 0                 // G
                data[idx + 2] = isTop ? 0 : 255   // B
                data[idx + 3] = 255               // A
            }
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
