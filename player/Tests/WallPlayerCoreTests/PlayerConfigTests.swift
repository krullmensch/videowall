import Foundation
import XCTest
@testable import WallPlayerCore

final class PlayerConfigTests: XCTestCase {
    private var temporaryDirectory: URL!

    override func setUpWithError() throws {
        temporaryDirectory = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: temporaryDirectory, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try FileManager.default.removeItem(at: temporaryDirectory)
    }

    func testDefaultsApplied() throws {
        let config = try loadConfig(#"{"mediaDir":"/media","unknown":"ignored"}"#)

        XCTAssertEqual(config, PlayerConfig(
            mediaDir: "/media",
            fallbackFile: nil,
            senderNames: ["WALL-1", "WALL-2", "WALL-3"],
            rotations: [.cw, .cw, .cw],
            fps: 30,
            statsIntervalSeconds: 10
        ))
    }

    func testRejectsTwoSenders() throws {
        XCTAssertThrowsError(try loadConfig(#"{"mediaDir":"/media","senderNames":["one","two"]}"#)) { error in
            guard case PlayerConfigError.invalid = error else {
                return XCTFail("Expected PlayerConfigError.invalid, got \(error)")
            }
        }
    }

    func testRejectsFps0() throws {
        XCTAssertThrowsError(try loadConfig(#"{"mediaDir":"/media","fps":0}"#)) { error in
            guard case PlayerConfigError.invalid = error else {
                return XCTFail("Expected PlayerConfigError.invalid, got \(error)")
            }
        }
    }

    func testMissingMediaDirThrows() throws {
        XCTAssertThrowsError(try loadConfig(#"{"fps":30}"#))
    }

    func testFallbackImageDecoded() throws {
        let withImage = try loadConfig(#"{"mediaDir":"/media","fallbackImage":"standby.png"}"#)
        XCTAssertEqual(withImage.fallbackImage, "standby.png")

        let withoutImage = try loadConfig(#"{"mediaDir":"/media"}"#)
        XCTAssertNil(withoutImage.fallbackImage)
    }

    func testSimulationDefaultsToFalseAndDecodesTrue() throws {
        XCTAssertFalse(try loadConfig(#"{"mediaDir":"/media"}"#).simulation)
        XCTAssertFalse(try loadConfig(#"{"mediaDir":"/media","simulation":false}"#).simulation)
        XCTAssertTrue(try loadConfig(#"{"mediaDir":"/media","simulation":true}"#).simulation)
    }

    private func loadConfig(_ json: String) throws -> PlayerConfig {
        let url = temporaryDirectory.appendingPathComponent("config.json")
        try Data(json.utf8).write(to: url)
        return try PlayerConfig.load(from: url)
    }
}
