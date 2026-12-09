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
        let data = try JSONSerialization.data(withJSONObject: object)
        try data.write(to: playlistURL)
    }

    private func fileName(_ url: URL?) throws -> String? {
        try XCTUnwrap(url).lastPathComponent
    }
}
