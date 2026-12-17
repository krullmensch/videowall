import XCTest
@testable import WallControlCore

final class ControlPathsTests: XCTestCase {
    func testLiveDefaultsAreDerivedFromHome() {
        let home = URL(fileURLWithPath: "/Users/test", isDirectory: true)
        let p = ControlPaths.live(home: home)
        XCTAssertEqual(p.binDirectory.path, "/Users/test/Library/Application Support/videowand/bin")
        XCTAssertEqual(p.mediaDirectory.path, "/Users/test/WallMedia")
        XCTAssertEqual(p.playerConfigURL.path, "/Users/test/Library/Application Support/wall-player/config.json")
        XCTAssertEqual(p.workerEnvURL.path, "/Users/test/Library/Application Support/wall-worker/worker.env")
        XCTAssertEqual(p.workerAppURL.path, "/Users/test/Library/Application Support/wall-worker/app")
        XCTAssertEqual(p.installerLogURL.path, "/Users/test/Library/Logs/wall-installer.log")
        XCTAssertEqual(p.controlAppBundleURL.path, "/Users/test/Applications/Videowand.app")
        XCTAssertEqual(p.controlSettingsURL.path, "/Users/test/Library/Application Support/videowand/control-settings.json")
        XCTAssertEqual(p.legacyPlayerBinURL.path, "/usr/local/bin/wall-player")
        XCTAssertEqual(p.playerLabel, "de.hochschule.wall-player")
        XCTAssertEqual(ControlPaths.controlLabel, "de.hochschule.wall-control")
    }

    func testOverridesForBinAndMediaDirectory() {
        let p = ControlPaths.live(home: URL(fileURLWithPath: "/Users/test"),
                                  binDirectory: URL(fileURLWithPath: "/opt/bin"),
                                  mediaDirectory: URL(fileURLWithPath: "/Volumes/Media"))
        XCTAssertEqual(p.binDirectory.path, "/opt/bin")
        XCTAssertEqual(p.mediaDirectory.path, "/Volumes/Media")
    }
}
