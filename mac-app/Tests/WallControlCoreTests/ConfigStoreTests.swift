import XCTest
@testable import WallControlCore

final class ConfigStoreTests: XCTestCase {
    private var home: URL!
    private var paths: ControlPaths!
    private var store: ConfigStore!

    override func setUpWithError() throws {
        home = FileManager.default.temporaryDirectory
            .appendingPathComponent("ConfigStoreTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
        paths = ControlPaths.live(home: home)
        store = ConfigStore(paths: paths)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: home)
    }

    private func permissions(_ url: URL) throws -> Int {
        let attrs = try FileManager.default.attributesOfItem(atPath: url.path)
        return (attrs[.posixPermissions] as? NSNumber)?.intValue ?? -1
    }

    func testSaveWorkerEnvPreservesCommentsUnknownKeysAndEnforces0600() throws {
        let original = """
        WALL_SERVER_URL=https://wall.example.org
        WALL_DEVICE_TOKEN=change-me-too
        WALL_MEDIA_DIR=/Users/x/WallMedia
        # WALL_STORY_RENDER_MODE=immediate_throttled
        # WALL_RENDER_WINDOW_START=01:00
        WALL_FFMPEG_THREADS=4

        # trailing comment
        """
        try FileManager.default.createDirectory(at: paths.workerConfigDir, withIntermediateDirectories: true)
        try original.write(to: paths.workerEnvURL, atomically: true, encoding: .utf8)
        // Pre-existing file is world-readable: saving must tighten, never keep, the mode.
        try FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: paths.workerEnvURL.path)

        var config = try store.loadWorkerEnv()
        XCTAssertEqual(config.serverUrl, "https://wall.example.org")
        XCTAssertEqual(config.extraEntries["WALL_FFMPEG_THREADS"], "4")
        config.serverUrl = "https://wall.hs.example"
        config.deviceToken = "tok+/=abc"
        try store.saveWorkerEnv(config)

        let text = try String(contentsOf: paths.workerEnvURL, encoding: .utf8)
        let lines = text.components(separatedBy: "\n")
        XCTAssertTrue(lines.contains("WALL_SERVER_URL=https://wall.hs.example"))
        XCTAssertTrue(lines.contains("WALL_DEVICE_TOKEN=tok+/=abc"))
        XCTAssertTrue(lines.contains("WALL_MEDIA_DIR=/Users/x/WallMedia"))
        XCTAssertTrue(lines.contains("# WALL_STORY_RENDER_MODE=immediate_throttled"))
        XCTAssertTrue(lines.contains("# WALL_RENDER_WINDOW_START=01:00"))
        XCTAssertTrue(lines.contains("WALL_FFMPEG_THREADS=4"))
        XCTAssertTrue(lines.contains("# trailing comment"))
        XCTAssertFalse(text.contains("change-me-too"))
        XCTAssertEqual(try permissions(paths.workerEnvURL), 0o600)
        XCTAssertFalse(FileManager.default.fileExists(atPath: paths.workerEnvURL.path + ".tmp"))

        let reloaded = try store.loadWorkerEnv()
        XCTAssertEqual(reloaded.serverUrl, "https://wall.hs.example")
        XCTAssertEqual(reloaded.deviceToken, "tok+/=abc")
        XCTAssertEqual(reloaded.extraEntries["WALL_FFMPEG_THREADS"], "4")
    }

    func testSaveWorkerEnvCreatesMissingFileWith0600AndAppendsMissingKeys() throws {
        XCTAssertFalse(FileManager.default.fileExists(atPath: paths.workerEnvURL.path))
        let initial = try store.loadWorkerEnv()
        XCTAssertEqual(initial.serverUrl, "")
        XCTAssertEqual(initial.mediaDir, paths.mediaDirectory.path)
        XCTAssertEqual(initial.encoder, .videotoolbox)
        XCTAssertFalse(initial.isConfiguredForLaunch)

        var config = initial
        config.serverUrl = "https://wall.hs.example"
        config.deviceToken = "secret"
        config.encoder = .libx264
        config.extraEntries["WALL_FFMPEG_THREADS"] = "2"
        try store.saveWorkerEnv(config)

        XCTAssertEqual(try permissions(paths.workerEnvURL), 0o600)
        let reloaded = try store.loadWorkerEnv()
        XCTAssertEqual(reloaded, config)
        XCTAssertTrue(reloaded.isConfiguredForLaunch)
    }

    func testSaveWorkerEnvQuotesValuesThatNeedItAndRoundTrips() throws {
        var config = try store.loadWorkerEnv()
        config.serverUrl = "https://wall.hs.example"
        config.deviceToken = "to ken'with $pecial"
        config.mediaDir = "/Volumes/My Media/Wall"
        try store.saveWorkerEnv(config)
        let reloaded = try store.loadWorkerEnv()
        XCTAssertEqual(reloaded.deviceToken, "to ken'with $pecial")
        XCTAssertEqual(reloaded.mediaDir, "/Volumes/My Media/Wall")
    }

    func testPlaceholderValuesAreNotConfiguredForLaunch() {
        func make(_ url: String, _ token: String) -> WorkerEnvConfig {
            WorkerEnvConfig(serverUrl: url, deviceToken: token, mediaDir: "/m", encoder: .videotoolbox, extraEntries: [:])
        }
        XCTAssertFalse(make("https://wall.example.org", "real-token").isConfiguredForLaunch)
        XCTAssertFalse(make("https://wall.example.org/", "real-token").isConfiguredForLaunch)
        XCTAssertFalse(make("https://wall.hs.example", "change-me-too").isConfiguredForLaunch)
        XCTAssertFalse(make("https://wall.hs.example", "change-me").isConfiguredForLaunch)
        XCTAssertFalse(make("", "real-token").isConfiguredForLaunch)
        XCTAssertFalse(make("https://wall.hs.example", "").isConfiguredForLaunch)
        XCTAssertFalse(make("  ", "  ").isConfiguredForLaunch)
        XCTAssertTrue(make("https://wall.hs.example", "real-token").isConfiguredForLaunch)
    }

    func testPlayerConfigRewriteKeepsTheSimulationKeyAndAddsNoneWhenMissing() throws {
        try FileManager.default.createDirectory(at: paths.playerConfigURL.deletingLastPathComponent(),
                                                withIntermediateDirectories: true)
        func rewritten(_ json: String) throws -> [String: Any] {
            try Data(json.utf8).write(to: paths.playerConfigURL)
            var doc = try store.loadPlayerConfig()
            doc.rotations = [.ccw, .ccw, .ccw]
            try store.savePlayerConfig(doc)
            let data = try Data(contentsOf: paths.playerConfigURL)
            return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        }

        XCTAssertEqual(try rewritten(#"{"mediaDir":"/m","simulation":true}"#)["simulation"] as? Bool, true)
        XCTAssertNil(try rewritten(#"{"mediaDir":"/m"}"#)["simulation"])
    }

    func testPlayerConfigRoundTripPreservesOptionalFields() throws {
        let doc = PlayerConfigDocument(
            mediaDir: "/Users/x/WallMedia",
            fallbackFile: "/Users/x/fallback.mp4",
            fallbackImage: "/Users/x/fallback.png",
            senderNames: ["A", "B", "C"],
            rotations: [.cw, .ccw, .cw],
            fps: 25,
            statsIntervalSeconds: 5)
        try store.savePlayerConfig(doc)
        XCTAssertEqual(try store.loadPlayerConfig(), doc)

        // The file must stay readable by the player's own decoder keys.
        let json = try JSONSerialization.jsonObject(with: Data(contentsOf: paths.playerConfigURL)) as? [String: Any]
        XCTAssertEqual(Set(json?.keys.map { $0 } ?? []),
                       ["mediaDir", "fallbackFile", "fallbackImage", "senderNames", "rotations", "fps", "statsIntervalSeconds"])
        XCTAssertEqual(json?["rotations"] as? [String], ["cw", "ccw", "cw"])
        XCTAssertFalse(FileManager.default.fileExists(atPath: paths.playerConfigURL.path + ".tmp"))
    }

    func testPlayerConfigOmitsNilOptionalsAndAppliesDefaultsOnLoad() throws {
        try FileManager.default.createDirectory(
            at: paths.playerConfigURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(#"{"mediaDir":"/m"}"#.utf8).write(to: paths.playerConfigURL)
        let loaded = try store.loadPlayerConfig()
        XCTAssertEqual(loaded.mediaDir, "/m")
        XCTAssertNil(loaded.fallbackFile)
        XCTAssertEqual(loaded.senderNames, ["WALL-1", "WALL-2", "WALL-3"])
        XCTAssertEqual(loaded.rotations, [.cw, .cw, .cw])
        XCTAssertEqual(loaded.fps, 30)
        XCTAssertEqual(loaded.statsIntervalSeconds, 10)
    }

    func testPlayerConfigMissingFileYieldsDefaultsWithConfiguredMediaDir() throws {
        let loaded = try store.loadPlayerConfig()
        XCTAssertEqual(loaded.mediaDir, paths.mediaDirectory.path)
        XCTAssertEqual(loaded.fps, 30)
    }

    func testPlayerConfigValidationMatchesPlayer() throws {
        var bad = PlayerConfigDocument.defaultValue
        bad.senderNames = ["only-one"]
        XCTAssertThrowsError(try store.savePlayerConfig(bad))
        bad = PlayerConfigDocument.defaultValue
        bad.rotations = [.cw]
        XCTAssertThrowsError(try store.savePlayerConfig(bad))
        bad = PlayerConfigDocument.defaultValue
        bad.fps = 61
        XCTAssertThrowsError(try store.savePlayerConfig(bad))
        bad.fps = 0
        XCTAssertThrowsError(try store.savePlayerConfig(bad))
        XCTAssertFalse(FileManager.default.fileExists(atPath: paths.playerConfigURL.path))
    }

    func testControlSettingsDefaultsAndRoundTrip() throws {
        let defaults = try store.loadControlSettings()
        XCTAssertNil(defaults.repoPath)
        XCTAssertTrue(defaults.closeWindowMovesToMenuBar)
        XCTAssertFalse(defaults.launchAtLoginInMenuBar)

        let custom = ControlSettings(repoPath: "/Users/x/Videowall", closeWindowMovesToMenuBar: false, launchAtLoginInMenuBar: true)
        try store.saveControlSettings(custom)
        XCTAssertEqual(try store.loadControlSettings(), custom)

        // Partially written file falls back per-field.
        try Data(#"{"repoPath":"/r"}"#.utf8).write(to: paths.controlSettingsURL)
        let partial = try store.loadControlSettings()
        XCTAssertEqual(partial.repoPath, "/r")
        XCTAssertTrue(partial.closeWindowMovesToMenuBar)
        XCTAssertFalse(partial.launchAtLoginInMenuBar)
    }
}
