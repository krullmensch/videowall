import Foundation
import XCTest
@testable import WallPlayerCore

final class PlaylistTests: XCTestCase {
    private var temporaryDirectory: URL!
    private var mediaDirectory: URL!

    override func setUpWithError() throws {
        temporaryDirectory = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        mediaDirectory = temporaryDirectory.appendingPathComponent("media", isDirectory: true)
        try FileManager.default.createDirectory(at: mediaDirectory, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try FileManager.default.removeItem(at: temporaryDirectory)
    }

    func testLoopsInOrder() throws {
        try createMediaFiles(["a.mp4", "b.mp4", "c.mp4"])
        try writePlaylist(items: ["a.mp4", "b.mp4", "c.mp4"], revision: 1)
        let playlist = Playlist(config: config())

        XCTAssertEqual(try fileName(playlist.next()), "a.mp4")
        XCTAssertEqual(try fileName(playlist.next()), "b.mp4")
        XCTAssertEqual(try fileName(playlist.next()), "c.mp4")
        XCTAssertEqual(try fileName(playlist.next()), "a.mp4")
    }

    func testSkipsMissingAndEmptyFiles() throws {
        try createMediaFiles(["a.mp4", "c.mp4"])
        try createMediaFile("empty0", contents: Data())
        try writePlaylist(items: ["a.mp4", "missing.mp4", "empty0", "c.mp4"], revision: 1)
        let playlist = Playlist(config: config())

        XCTAssertEqual(try fileName(playlist.next()), "a.mp4")
        XCTAssertEqual(try fileName(playlist.next()), "c.mp4")
        XCTAssertEqual(try fileName(playlist.next()), "a.mp4")
    }

    func testPlayNowJumpsThenContinuesAfterIt() throws {
        try createMediaFiles(["a.mp4", "b.mp4", "c.mp4", "d.mp4"])
        try writePlaylist(items: ["a.mp4", "b.mp4", "c.mp4", "d.mp4"], revision: 1)
        let playlist = Playlist(config: config())
        XCTAssertEqual(try fileName(playlist.next()), "a.mp4")

        try writePlaylist(items: ["a.mp4", "b.mp4", "c.mp4", "d.mp4"], playNow: "c.mp4", revision: 2)
        playlist.reload()

        XCTAssertEqual(try fileName(playlist.next()), "c.mp4")
        XCTAssertEqual(try fileName(playlist.next()), "d.mp4")
        XCTAssertEqual(try fileName(playlist.next()), "a.mp4")
    }

    func testPlayNowOnlyOncePerRevision() throws {
        try createMediaFiles(["a.mp4", "b.mp4", "c.mp4"])
        try writePlaylist(items: ["a.mp4", "b.mp4", "c.mp4"], revision: 7)
        let playlist = Playlist(config: config())
        XCTAssertEqual(try fileName(playlist.next()), "a.mp4")

        try writePlaylist(items: ["a.mp4", "b.mp4", "c.mp4"], playNow: "c.mp4", revision: 7)
        playlist.reload()

        XCTAssertEqual(try fileName(playlist.next()), "b.mp4")
        XCTAssertEqual(try fileName(playlist.next()), "c.mp4")
    }

    func testFirstUnseenPlayNowRevisionIsHonored() throws {
        try createMediaFiles(["a.mp4", "b.mp4", "c.mp4"])
        try writePlaylist(items: ["a.mp4", "b.mp4", "c.mp4"], playNow: "b.mp4", revision: 1)
        let playlist = Playlist(config: config())

        XCTAssertEqual(try fileName(playlist.next()), "b.mp4")
        XCTAssertEqual(try fileName(playlist.next()), "c.mp4")
    }

    func testFallbackWhenEmpty() throws {
        try createMediaFile("fallback.mp4")
        try writePlaylist(items: [], revision: 1)
        let playlist = Playlist(config: config(fallbackFile: "fallback.mp4"))

        XCTAssertEqual(playlist.next(), mediaDirectory.appendingPathComponent("fallback.mp4"))

        let noFallback = Playlist(config: config())
        XCTAssertNil(noFallback.next())
    }

    func testFallbackMustExistAndBeNonempty() throws {
        try createMediaFile("empty-fallback.mp4", contents: Data())
        try writePlaylist(items: [], revision: 1)

        XCTAssertNil(Playlist(config: config(fallbackFile: "missing-fallback.mp4")).next())
        XCTAssertNil(Playlist(config: config(fallbackFile: "empty-fallback.mp4")).next())
    }

    func testAbsoluteFallbackPathIsUsedAsIs() throws {
        let absoluteFallback = temporaryDirectory.appendingPathComponent("absolute-fallback.mp4")
        try Data([1]).write(to: absoluteFallback)
        try writePlaylist(items: [], revision: 1)

        XCTAssertEqual(Playlist(config: config(fallbackFile: absoluteFallback.path)).next(), absoluteFallback)
    }

    func testInvalidJsonKeepsLastList() throws {
        try createMediaFiles(["a.mp4", "b.mp4"])
        try writePlaylist(items: ["a.mp4", "b.mp4"], revision: 1)
        let playlist = Playlist(config: config())
        XCTAssertEqual(try fileName(playlist.next()), "a.mp4")

        try Data(#"{"items":["#.utf8).write(to: playlistURL)
        playlist.reload()

        XCTAssertEqual(try fileName(playlist.next()), "b.mp4")
        XCTAssertEqual(try fileName(playlist.next()), "a.mp4")
    }

    func testMissingFileAfterValidLoadKeepsLastList() throws {
        try createMediaFiles(["a.mp4", "b.mp4"])
        try writePlaylist(items: ["a.mp4", "b.mp4"], revision: 1)
        let playlist = Playlist(config: config())
        XCTAssertEqual(try fileName(playlist.next()), "a.mp4")

        try FileManager.default.removeItem(at: playlistURL)
        playlist.reload()

        XCTAssertEqual(try fileName(playlist.next()), "b.mp4")
        XCTAssertEqual(try fileName(playlist.next()), "a.mp4")
    }

    func testReloadContinuesAfterCurrentItemWhenStillListed() throws {
        try createMediaFiles(["a.mp4", "b.mp4", "c.mp4"])
        try writePlaylist(items: ["a.mp4", "b.mp4"], revision: 1)
        let playlist = Playlist(config: config())
        XCTAssertEqual(try fileName(playlist.next()), "a.mp4")

        try writePlaylist(items: ["b.mp4", "a.mp4", "c.mp4"], revision: 2)
        playlist.reload()

        XCTAssertEqual(try fileName(playlist.next()), "c.mp4")
    }

    func testReloadStartsAtFirstWhenCurrentItemIsRemoved() throws {
        try createMediaFiles(["a.mp4", "b.mp4", "c.mp4"])
        try writePlaylist(items: ["a.mp4", "b.mp4"], revision: 1)
        let playlist = Playlist(config: config())
        XCTAssertEqual(try fileName(playlist.next()), "a.mp4")

        try writePlaylist(items: ["b.mp4", "c.mp4"], revision: 2)
        playlist.reload()

        XCTAssertEqual(try fileName(playlist.next()), "b.mp4")
    }

    func testReloadContinuesAfterDisappearedStoryInsteadOfResettingToZero() throws {
        let original = ["b1.mp4", "s1.mp4", "b2.mp4", "s2.mp4", "b1.mp4", "s3.mp4", "b2.mp4", "s1.mp4"]
        try createMediaFiles(["b1.mp4", "s1.mp4", "b2.mp4", "s2.mp4", "s3.mp4"])
        try writePlaylist(items: original, revision: 1)
        let playlist = Playlist(config: config())

        for _ in 0..<5 {
            _ = playlist.next()
        }
        XCTAssertEqual(try fileName(playlist.next()), "s3.mp4")

        try writePlaylist(items: ["b1.mp4", "s1.mp4", "b2.mp4", "s2.mp4", "b1.mp4", "b2.mp4", "s1.mp4"], revision: 2)
        playlist.reload()

        XCTAssertEqual(try fileName(playlist.next()), "b2.mp4")
        XCTAssertEqual(try fileName(playlist.next()), "s1.mp4")
        XCTAssertEqual(try fileName(playlist.next()), "b1.mp4")
    }

    func testReloadSwapsStoryHashAndContinuesForward() throws {
        try createMediaFiles(["b1.mp4", "s1_aaaa1111.mp4", "s1_bbbb2222.mp4", "b2.mp4"])
        try writePlaylist(items: ["b1.mp4", "s1_aaaa1111.mp4", "b2.mp4"], revision: 1)
        let playlist = Playlist(config: config())
        XCTAssertEqual(try fileName(playlist.next()), "b1.mp4")
        XCTAssertEqual(try fileName(playlist.next()), "s1_aaaa1111.mp4")

        try writePlaylist(items: ["b1.mp4", "s1_bbbb2222.mp4", "b2.mp4"], revision: 2)
        playlist.reload()

        XCTAssertEqual(try fileName(playlist.next()), "b2.mp4")
        XCTAssertEqual(try fileName(playlist.next()), "b1.mp4")
        XCTAssertEqual(try fileName(playlist.next()), "s1_bbbb2222.mp4")
    }

    func testReloadWithDuplicateItemsKeepsNearestOccurrence() throws {
        try createMediaFiles(["b1.mp4", "s1.mp4", "s2.mp4", "s3.mp4"])
        try writePlaylist(items: ["b1.mp4", "s1.mp4", "b1.mp4", "s2.mp4"], revision: 1)
        let playlist = Playlist(config: config())
        XCTAssertEqual(try fileName(playlist.next()), "b1.mp4")
        XCTAssertEqual(try fileName(playlist.next()), "s1.mp4")
        XCTAssertEqual(try fileName(playlist.next()), "b1.mp4")

        try writePlaylist(items: ["b1.mp4", "s1.mp4", "b1.mp4", "s2.mp4", "s3.mp4"], revision: 2)
        playlist.reload()

        XCTAssertEqual(try fileName(playlist.next()), "s2.mp4")
    }

    func testDoubleReloadBeforeNextDoesNotSkipSuccessor() throws {
        try createMediaFiles(["b1.mp4", "s1.mp4", "b2.mp4", "b3.mp4"])
        try writePlaylist(items: ["b1.mp4", "s1.mp4", "b2.mp4", "b3.mp4"], revision: 1)
        let playlist = Playlist(config: config())
        XCTAssertEqual(try fileName(playlist.next()), "b1.mp4")
        XCTAssertEqual(try fileName(playlist.next()), "s1.mp4")

        try writePlaylist(items: ["b1.mp4", "b2.mp4", "b3.mp4"], revision: 2)
        playlist.reload()
        try writePlaylist(items: ["b1.mp4", "b3.mp4"], revision: 3)
        playlist.reload()

        XCTAssertEqual(try fileName(playlist.next()), "b3.mp4")
    }

    func testMissingPlaylistIsAnEmptyList() throws {
        try createMediaFile("fallback.mp4")

        XCTAssertEqual(Playlist(config: config(fallbackFile: "fallback.mp4")).next(),
                       mediaDirectory.appendingPathComponent("fallback.mp4"))
        XCTAssertNil(Playlist(config: config()).next())
    }

    func testUnplayableListReturnsFallbackOrNilWithoutLoopingForever() throws {
        try createMediaFile("fallback.mp4")
        try writePlaylist(items: ["missing.mp4"], revision: 1)

        XCTAssertEqual(Playlist(config: config(fallbackFile: "fallback.mp4")).next(),
                       mediaDirectory.appendingPathComponent("fallback.mp4"))
        XCTAssertNil(Playlist(config: config()).next())
    }

    func testDynamicFallbackDistinguishesOmittedFromExplicitNull() throws {
        try createMediaFiles(["config-fallback.mp4", "dynamic-fallback.mp4"])
        try writeRawPlaylist(["items": [], "revision": 1])
        let playlist = Playlist(config: config(fallbackFile: "config-fallback.mp4"))

        // Omitted "fallback" key keeps config fallbackFile.
        XCTAssertEqual(try fileName(playlist.next()), "config-fallback.mp4")

        // Explicit string overrides config fallbackFile.
        try writeRawPlaylist(["items": [], "revision": 2, "fallback": "dynamic-fallback.mp4"])
        playlist.reload()
        XCTAssertEqual(try fileName(playlist.next()), "dynamic-fallback.mp4")

        // Explicit null clears fallback even when config has fallbackFile.
        try writeRawPlaylist(["items": [], "revision": 3, "fallback": NSNull()])
        playlist.reload()
        XCTAssertNil(playlist.next())

        // Removing the key reverts to config fallbackFile.
        try writeRawPlaylist(["items": [], "revision": 4])
        playlist.reload()
        XCTAssertEqual(try fileName(playlist.next()), "config-fallback.mp4")
    }

    func testDynamicRotationsFpsAndCalibrationLiveAccessors() throws {
        try createMediaFiles(["a.mp4"])
        try writeRawPlaylist([
            "items": ["a.mp4"],
            "revision": 1,
            "rotations": ["ccw", "cw", "ccw"],
            "fps": 25,
            "calibration": ["active": true, "bezelPx": 110]
        ])
        let playlist = Playlist(config: config())

        XCTAssertEqual(playlist.dynamicRotations, [.ccw, .cw, .ccw])
        XCTAssertEqual(playlist.dynamicFps, 25)
        XCTAssertEqual(playlist.calibration, CalibrationConfig(active: true, bezelPx: 110))

        // Invalid rotations/fps and omitted calibration fall back cleanly.
        try writeRawPlaylist([
            "items": ["a.mp4"],
            "revision": 2,
            "rotations": ["cw", "cw"],
            "fps": 99
        ])
        playlist.reload()
        XCTAssertNil(playlist.dynamicRotations)
        XCTAssertNil(playlist.dynamicFps)
        XCTAssertEqual(playlist.calibration, CalibrationConfig(active: false, bezelPx: 99))
    }

    func testProgressBarEnabledDefaultsToTrueAndFollowsReload() throws {
        try createMediaFiles(["a.mp4"])
        try writeRawPlaylist(["items": ["a.mp4"], "revision": 1])
        let playlist = Playlist(config: config())
        XCTAssertTrue(playlist.progressBarEnabled)

        try writeRawPlaylist(["items": ["a.mp4"], "revision": 2, "laufzeitbalken": false])
        XCTAssertTrue(playlist.reloadIfChanged())
        XCTAssertFalse(playlist.progressBarEnabled)

        try writeRawPlaylist(["items": ["a.mp4"], "revision": 3, "laufzeitbalken": true])
        XCTAssertTrue(playlist.reloadIfChanged())
        XCTAssertTrue(playlist.progressBarEnabled)

        try writeRawPlaylist(["items": ["a.mp4"], "revision": 4, "laufzeitbalken": false])
        XCTAssertTrue(playlist.reloadIfChanged())
        try writeRawPlaylist(["items": ["a.mp4"], "revision": 5])
        XCTAssertTrue(playlist.reloadIfChanged())
        XCTAssertTrue(playlist.progressBarEnabled, "a playlist without the field means on")
    }

    func testReloadIfChangedDetectsFileChanges() throws {
        try createMediaFiles(["a.mp4", "b.mp4"])
        try writePlaylist(items: ["a.mp4"], revision: 1)
        let playlist = Playlist(config: config())

        XCTAssertFalse(playlist.reloadIfChanged())

        try writePlaylist(items: ["a.mp4", "b.mp4"], revision: 2)
        XCTAssertTrue(playlist.reloadIfChanged())
        XCTAssertFalse(playlist.reloadIfChanged())
    }

    func testHasImmediatePlayNow() throws {
        try createMediaFiles(["a.mp4", "b.mp4"])
        try writePlaylist(items: ["a.mp4", "b.mp4"], revision: 1)
        let playlist = Playlist(config: config())
        XCTAssertFalse(playlist.hasImmediatePlayNow)
        XCTAssertEqual(try fileName(playlist.next()), "a.mp4")

        // Unplayable playNow does not trigger immediate jump.
        try writePlaylist(items: ["a.mp4", "b.mp4"], playNow: "missing.mp4", revision: 2)
        playlist.reload()
        XCTAssertFalse(playlist.hasImmediatePlayNow)

        // Playable playNow with new revision triggers immediate jump until consumed.
        try writePlaylist(items: ["a.mp4", "b.mp4"], playNow: "b.mp4", revision: 3)
        playlist.reload()
        XCTAssertTrue(playlist.hasImmediatePlayNow)
        XCTAssertEqual(try fileName(playlist.next()), "b.mp4")
        XCTAssertFalse(playlist.hasImmediatePlayNow)

        // Same revision does not re-trigger.
        try writePlaylist(items: ["a.mp4", "b.mp4"], playNow: "a.mp4", revision: 3)
        playlist.reload()
        XCTAssertFalse(playlist.hasImmediatePlayNow)
    }

    func testStickyPlayNowDoesNotRetriggerOnUnrelatedRevisionBumps() throws {
        try createMediaFiles(["a.mp4", "b.mp4"])
        let items = ["a.mp4", "b.mp4"]
        try writeRawPlaylist(["items": items, "playNow": "b.mp4", "revision": 3, "playNowRevision": 3])
        let playlist = Playlist(config: config())
        XCTAssertEqual(try fileName(playlist.next()), "b.mp4")
        XCTAssertEqual(try fileName(playlist.next()), "a.mp4")

        // New revision (story sync, calibration, new render) with the same old play-now command.
        try writeRawPlaylist(["items": items, "playNow": "b.mp4", "revision": 4, "playNowRevision": 3])
        playlist.reload()
        XCTAssertFalse(playlist.hasImmediatePlayNow)
        XCTAssertEqual(try fileName(playlist.next()), "b.mp4")
        XCTAssertEqual(try fileName(playlist.next()), "a.mp4")

        // Pressing "play now" again on the same item is a new command.
        try writeRawPlaylist(["items": items, "playNow": "b.mp4", "revision": 5, "playNowRevision": 5])
        playlist.reload()
        XCTAssertTrue(playlist.hasImmediatePlayNow)
        XCTAssertEqual(try fileName(playlist.next()), "b.mp4")
    }

    private var playlistURL: URL {
        mediaDirectory.appendingPathComponent("playlist.json")
    }

    private func config(fallbackFile: String? = nil) -> PlayerConfig {
        PlayerConfig(mediaDir: mediaDirectory.path, fallbackFile: fallbackFile)
    }

    private func createMediaFiles(_ names: [String]) throws {
        for name in names {
            try createMediaFile(name)
        }
    }

    private func createMediaFile(_ name: String, contents: Data = Data([1])) throws {
        try contents.write(to: mediaDirectory.appendingPathComponent(name))
    }

    private func writePlaylist(items: [String], playNow: String? = nil, revision: Int) throws {
        var object: [String: Any] = ["items": items, "revision": revision]
        object["playNow"] = playNow ?? NSNull()
        try writeRawPlaylist(object)
    }

    private func writeRawPlaylist(_ object: [String: Any]) throws {
        let data = try JSONSerialization.data(withJSONObject: object)
        try data.write(to: playlistURL, options: .atomic)
    }

    private func fileName(_ url: URL?) throws -> String? {
        try XCTUnwrap(url).lastPathComponent
    }
}
