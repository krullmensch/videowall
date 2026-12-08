import CNDI
import CoreVideo
import Foundation
import WallPlayerCore
import XCTest
@testable import WallPlayerNDI

final class NDISinkTests: XCTestCase {
    func testSendersAreDiscoverable() throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["NDI_TESTS"] == "1", "Requires an installed NDI SDK and local NDI discovery")

        let names = ["TEST-1", "TEST-2", "TEST-3"]
        let sink = try NDISink(names: names)
        var pixelBuffer: CVPixelBuffer?
        XCTAssertEqual(CVPixelBufferCreate(kCFAllocatorDefault, 1920, 1080, kCVPixelFormatType_32BGRA, nil, &pixelBuffer), kCVReturnSuccess)
        let buffer = try XCTUnwrap(pixelBuffer)
        XCTAssertEqual(CVPixelBufferLockBaseAddress(buffer, []), kCVReturnSuccess)
        if let base = CVPixelBufferGetBaseAddress(buffer) {
            memset(base, 0, CVPixelBufferGetDataSize(buffer))
        }
        CVPixelBufferUnlockBaseAddress(buffer, [])
        sink.send(frames: [buffer, buffer, buffer], timecode: 0, fps: 30)

        var settings = NDIlib_find_create_t()
        settings.show_local_sources = true
        let finder = try XCTUnwrap(NDIlib_find_create_v2(&settings))
        defer { NDIlib_find_destroy(finder) }

        var found = Set<String>()
        let deadline = Date().addingTimeInterval(5)
        repeat {
            _ = NDIlib_find_wait_for_sources(finder, 250)
            var count: UInt32 = 0
            if let sources = NDIlib_find_get_current_sources(finder, &count) {
                for index in 0..<Int(count) {
                    if let name = sources[index].p_ndi_name {
                        found.insert(String(cString: name))
                    }
                }
            }
            if names.allSatisfy({ name in found.contains(where: { $0.hasSuffix("(\(name))") }) }) { return }
        } while Date() < deadline
        XCTFail("NDI sources not found: \(names.filter { name in !found.contains(where: { $0.hasSuffix("(\(name))") }) }); discovered \(found.sorted())")
    }

    func testWrongFrameCountDoesNotCrash() throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["NDI_TESTS"] == "1", "Requires an installed NDI SDK")
        let sink = try NDISink(names: ["TEST-1", "TEST-2", "TEST-3"])
        sink.send(frames: [], timecode: 0, fps: 30)
    }
}
