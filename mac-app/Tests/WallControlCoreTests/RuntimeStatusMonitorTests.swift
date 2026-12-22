import XCTest
@testable import WallControlCore

private final class Box<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: Value
    init(_ value: Value) { stored = value }
    var value: Value {
        get { lock.lock(); defer { lock.unlock() }; return stored }
        set { lock.lock(); stored = newValue; lock.unlock() }
    }
}

final class RuntimeStatusMonitorTests: XCTestCase {
    private var home: URL!
    private var paths: ControlPaths!
    private var logEngine: LogEngine!
    private var player: Box<ServiceState>!
    private var worker: Box<ServiceState>!
    private var clock: Box<Date>!

    private var media: URL { paths.mediaDirectory }

    override func setUpWithError() throws {
        home = FileManager.default.temporaryDirectory
            .appendingPathComponent("RuntimeStatusMonitorTests-\(UUID().uuidString)", isDirectory: true)
        paths = ControlPaths.live(home: home)
        try FileManager.default.createDirectory(at: media, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: paths.logsDirectory, withIntermediateDirectories: true)
        logEngine = LogEngine(installerLogURL: paths.installerLogURL)
        player = Box(ServiceState(label: ControlPaths.playerLabel, runState: .running, pid: 10, detail: "läuft (PID 10)"))
        worker = Box(ServiceState(label: ControlPaths.workerLabel, runState: .running, pid: 11, detail: "läuft (PID 11)"))
        clock = Box(Date())
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: home)
    }

    private func makeMonitor(redactor: SecretRedactor = SecretRedactor()) -> RuntimeStatusMonitor {
        let player = player!, worker = worker!, clock = clock!
        return RuntimeStatusMonitor(
            paths: paths, logEngine: logEngine, redactor: redactor, now: { clock.value },
            serviceStatus: { label in label == ControlPaths.playerLabel ? player.value : worker.value })
    }

    private func iso(_ date: Date, fractional: Bool = false) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = fractional ? [.withInternetDateTime, .withFractionalSeconds] : [.withInternetDateTime]
        return f.string(from: date)
    }

    private func writeJSON(_ object: [String: Any], to name: String) throws {
        let data = try JSONSerialization.data(withJSONObject: object)
        try data.write(to: media.appendingPathComponent(name))
    }

    private func writePlayerStatus(age: TimeInterval = 1, sinkKind: String? = "ndi", ndiActive: Bool = true,
                                   currentFile: String? = "clip.mp4", position: Double = 12.5) throws {
        var status: [String: Any] = [
            "updatedAt": iso(clock.value.addingTimeInterval(-age)),
            "currentFile": currentFile as Any? ?? NSNull(),
            "positionSeconds": position, "ndiActive": ndiActive, "calibrationActive": false,
            "sent": 300, "repeated": 2, "skippedFiles": 1, "blackFrames": 0,
        ]
        if let sinkKind { status["sinkKind"] = sinkKind }
        try writeJSON(status, to: ".player-status.json")
    }

    private func writeWorkerStatus(age: TimeInterval = 1, reachable: Bool = true, error: String? = nil,
                                   activeJob: [String: Any]? = nil, lastCompleted: [String: Any]? = nil) throws {
        try writeJSON([
            "updatedAt": iso(clock.value.addingTimeInterval(-age), fractional: true),
            "serverReachable": reachable,
            "lastHeartbeatOkAt": iso(clock.value.addingTimeInterval(-3), fractional: true),
            "lastServerError": error as Any? ?? NSNull(),
            "activeJob": activeJob as Any? ?? NSNull(),
            "lastCompletedJob": lastCompleted as Any? ?? NSNull(),
        ], to: ".worker-status.json")
    }

    private func appendLog(_ url: URL, _ text: String) throws {
        if !FileManager.default.fileExists(atPath: url.path) {
            FileManager.default.createFile(atPath: url.path, contents: nil)
        }
        let handle = try FileHandle(forWritingTo: url)
        defer { try? handle.close() }
        try handle.seekToEnd()
        try handle.write(contentsOf: Data(text.utf8))
    }

    // MARK: -

    func testSnapshotReadsProgressBarSettingAndDefaultsToOn() async throws {
        let monitor = makeMonitor()
        var snapshot = await monitor.refreshOnce()
        XCTAssertTrue(snapshot.progressBarEnabled, "no playlist.json")

        try writeJSON(["items": [], "revision": 1], to: "playlist.json")
        snapshot = await monitor.refreshOnce()
        XCTAssertTrue(snapshot.progressBarEnabled, "playlist from an older worker")

        try writeJSON(["items": [], "revision": 1, "laufzeitbalken": false], to: "playlist.json")
        snapshot = await monitor.refreshOnce()
        XCTAssertFalse(snapshot.progressBarEnabled)
    }

    func testReadsHealthyNdiPlayerAndReachableWorker() async throws {
        try writePlayerStatus()
        try writeWorkerStatus(activeJob: ["id": "b-42", "jobType": "beitrag", "startedAt": iso(clock.value)])
        try writeJSON(["items": ["a.mp4", "b.mp4", "c.mp4"], "playNow": NSNull(), "revision": 7], to: "playlist.json")
        try Data(count: 4096).write(to: media.appendingPathComponent("a.mp4"))

        let snapshot = await makeMonitor().refreshOnce()

        XCTAssertEqual(snapshot.overallHealth, .healthy)
        XCTAssertEqual(snapshot.playerService.runState, .running)
        XCTAssertEqual(snapshot.workerService.runState, .running)
        let player = try XCTUnwrap(snapshot.player)
        XCTAssertEqual(player.currentFile, "clip.mp4")
        XCTAssertEqual(player.positionSeconds, 12.5)
        XCTAssertTrue(player.ndiActive)
        XCTAssertEqual(player.sinkKind, .ndi)
        XCTAssertFalse(player.calibrationActive)
        XCTAssertEqual([player.sent, player.repeated, player.skippedFiles, player.blackFrames], [300, 2, 1, 0])
        XCTAssertTrue(player.isFresh)
        let worker = try XCTUnwrap(snapshot.worker)
        XCTAssertTrue(worker.serverReachable)
        XCTAssertTrue(worker.isFresh)
        XCTAssertNotNil(worker.lastHeartbeatOkAt)
        XCTAssertNil(worker.lastServerError)
        XCTAssertEqual(worker.activeJobDescription, "beitrag b-42")
        XCTAssertEqual(snapshot.playlistCount, 3)
        XCTAssertEqual(snapshot.playlistRevision, 7)
        XCTAssertGreaterThanOrEqual(snapshot.mediaUsedBytes, 4096)
        XCTAssertGreaterThan(snapshot.diskFreeBytes, 0)
        XCTAssertTrue(snapshot.statusSummary.contains("NDI aktiv"), snapshot.statusSummary)
    }

    func testDistinguishesNullSinkFromStaleOrInactiveNdiAndFallsBackToPlayerLog() async throws {
        // Explicit NullSink → warning.
        try writePlayerStatus(sinkKind: "null", ndiActive: false)
        var snapshot = await makeMonitor().refreshOnce()
        XCTAssertEqual(snapshot.player?.sinkKind, .null)
        XCTAssertEqual(snapshot.overallHealth, .warning)
        XCTAssertTrue(snapshot.statusSummary.contains("NullSink"), snapshot.statusSummary)

        // NDI build whose senders are not up → warning with a different message.
        try writePlayerStatus(sinkKind: "ndi", ndiActive: false)
        snapshot = await makeMonitor().refreshOnce()
        XCTAssertEqual(snapshot.player?.sinkKind, .ndi)
        XCTAssertFalse(snapshot.player?.ndiActive ?? true)
        XCTAssertEqual(snapshot.overallHealth, .warning)
        XCTAssertTrue(snapshot.statusSummary.contains("NDI inaktiv"), snapshot.statusSummary)

        // Stale NDI status must not read as active.
        try writePlayerStatus(age: 120, sinkKind: "ndi", ndiActive: true)
        snapshot = await makeMonitor().refreshOnce()
        XCTAssertEqual(snapshot.player?.isFresh, false)
        XCTAssertEqual(snapshot.player?.ndiActive, false)
        XCTAssertEqual(snapshot.overallHealth, .warning)
        XCTAssertTrue(snapshot.statusSummary.contains("veraltet"), snapshot.statusSummary)

        // Older binary without sinkKind: fall back to the latest startup in wall-player.log.
        try writePlayerStatus(sinkKind: nil, ndiActive: false)
        snapshot = await makeMonitor().refreshOnce()
        XCTAssertEqual(snapshot.player?.sinkKind, .unknown, "no log, no sinkKind")

        try appendLog(paths.playerLogURL, """
        wall-player: WARNING built without NDI SDK, frames are discarded (NullSink)
        wall-player: starting, mediaDir=/x, senders=["WALL-1"], fps=30

        """)
        snapshot = await makeMonitor().refreshOnce()
        XCTAssertEqual(snapshot.player?.sinkKind, .null)
        XCTAssertEqual(snapshot.overallHealth, .warning)

        // A later NDI-enabled start (no NullSink warning before it) wins over the older warning.
        try appendLog(paths.playerLogURL, "wall-player: stopped\nwall-player: starting, mediaDir=/x, senders=[], fps=30\n")
        try writePlayerStatus(sinkKind: nil, ndiActive: true)
        snapshot = await makeMonitor().refreshOnce()
        XCTAssertEqual(snapshot.player?.sinkKind, .ndi)
        XCTAssertEqual(snapshot.overallHealth, .healthy)
    }

    func testSimulatedOutputIsAWarningWithoutNullSinkWording() async throws {
        try writePlayerStatus(sinkKind: "simulation", ndiActive: true)
        try writeWorkerStatus()

        let snapshot = await makeMonitor().refreshOnce()

        XCTAssertEqual(snapshot.player?.sinkKind, .simulation)
        XCTAssertEqual(snapshot.player?.sinkKind.activeLabel, "NDI aktiv (Simulation)")
        XCTAssertEqual(PlayerSinkKind.ndi.activeLabel, "NDI aktiv")
        XCTAssertEqual(snapshot.overallHealth, .warning)
        XCTAssertTrue(snapshot.statusSummary.contains("NDI aktiv (Simulation)"), snapshot.statusSummary)
        XCTAssertFalse(snapshot.statusSummary.contains("NullSink"), snapshot.statusSummary)
    }

    func testHandlesMissingCorruptAndStaleStatusFilesGracefully() async throws {
        let monitor = makeMonitor()

        var snapshot = await monitor.refreshOnce()
        XCTAssertNil(snapshot.player)
        XCTAssertNil(snapshot.worker)
        XCTAssertEqual(snapshot.playlistCount, 0)
        XCTAssertEqual(snapshot.overallHealth, .warning)

        try Data("{ not json".utf8).write(to: media.appendingPathComponent(".player-status.json"))
        try Data("\u{0}\u{1}garbage".utf8).write(to: media.appendingPathComponent(".worker-status.json"))
        try Data("[1,2".utf8).write(to: media.appendingPathComponent("playlist.json"))
        snapshot = await monitor.refreshOnce()
        XCTAssertNil(snapshot.player)
        XCTAssertNil(snapshot.worker)
        XCTAssertEqual(snapshot.playlistCount, 0)
        XCTAssertEqual(snapshot.overallHealth, .warning)

        // Valid JSON of the wrong shape and without updatedAt counts as not fresh, not as a crash.
        try writeJSON(["sent": "many", "ndiActive": "yes"], to: ".player-status.json")
        snapshot = await monitor.refreshOnce()
        XCTAssertNotEqual(snapshot.player?.isFresh, true)
        XCTAssertEqual(snapshot.overallHealth, .warning)

        // Stale (> 30 s) player and worker status.
        try writePlayerStatus(age: 45)
        try writeWorkerStatus(age: 45)
        snapshot = await monitor.refreshOnce()
        XCTAssertEqual(snapshot.player?.isFresh, false)
        XCTAssertEqual(snapshot.worker?.isFresh, false)
        XCTAssertEqual(snapshot.overallHealth, .warning)
    }

    func testCrashLoopAndStoppedServicesAffectHealth() async throws {
        try writePlayerStatus()
        try writeWorkerStatus()
        worker.value = ServiceState(label: ControlPaths.workerLabel, runState: .stopped, detail: "gestoppt")
        var snapshot = await makeMonitor().refreshOnce()
        XCTAssertEqual(snapshot.overallHealth, .warning)

        player.value = ServiceState(label: ControlPaths.playerLabel, runState: .crashLoop, lastExitCode: 78,
                                    detail: "startet wiederholt neu")
        snapshot = await makeMonitor().refreshOnce()
        XCTAssertEqual(snapshot.overallHealth, .error)
        XCTAssertEqual(snapshot.playerService.runState, .crashLoop)
    }

    func testUnreachableServerIsWarningAndLastServerErrorIsRedacted() async throws {
        let secret = "tok-1234567890-secret"
        try writePlayerStatus()
        try writeWorkerStatus(reachable: false,
                              error: "HTTP 401 for Authorization: Bearer abcDEF123 and \(secret)")
        let snapshot = await makeMonitor(redactor: SecretRedactor(secrets: [secret])).refreshOnce()

        let worker = try XCTUnwrap(snapshot.worker)
        XCTAssertFalse(worker.serverReachable)
        let error = try XCTUnwrap(worker.lastServerError)
        XCTAssertFalse(error.contains(secret))
        XCTAssertFalse(error.contains("abcDEF123"))
        XCTAssertTrue(error.contains(SecretRedactor.placeholder))
        XCTAssertEqual(snapshot.overallHealth, .warning)
        XCTAssertFalse(snapshot.statusSummary.contains(secret))

        // Nothing unredacted reaches the log engine either.
        let report = logEngine.diagnosticReport(systemHeader: "test")
        XCTAssertFalse(report.contains(secret))
        XCTAssertFalse(report.contains("abcDEF123"))
    }

    func testLoadsPreviewOnlyWhenForegroundActiveAndMtimeChanged() async throws {
        let previewURL = media.appendingPathComponent(".player-preview.jpg")
        let first = Data("jpeg-one".utf8)
        try first.write(to: previewURL)
        let t1 = Date(timeIntervalSince1970: 1_800_000_000)
        try FileManager.default.setAttributes([.modificationDate: t1], ofItemAtPath: previewURL.path)
        let monitor = makeMonitor()

        var snapshot = await monitor.refreshOnce()
        XCTAssertNil(snapshot.previewImageData, "background mode never decodes the preview")
        XCTAssertNil(snapshot.previewModifiedAt)

        monitor.setForegroundActive(true)
        snapshot = await monitor.refreshOnce()
        XCTAssertEqual(snapshot.previewImageData, first)
        XCTAssertEqual(snapshot.previewModifiedAt, t1)

        // Content changes but mtime stays: cached data is kept (no re-read).
        try Data("jpeg-two".utf8).write(to: previewURL)
        try FileManager.default.setAttributes([.modificationDate: t1], ofItemAtPath: previewURL.path)
        snapshot = await monitor.refreshOnce()
        XCTAssertEqual(snapshot.previewImageData, first)

        // New mtime: reloaded.
        let t2 = t1.addingTimeInterval(10)
        try FileManager.default.setAttributes([.modificationDate: t2], ofItemAtPath: previewURL.path)
        snapshot = await monitor.refreshOnce()
        XCTAssertEqual(snapshot.previewImageData, Data("jpeg-two".utf8))
        XCTAssertEqual(snapshot.previewModifiedAt, t2)

        monitor.setForegroundActive(false)
        snapshot = await monitor.refreshOnce()
        XCTAssertNil(snapshot.previewImageData)
    }

    func testEmitsCompactEventsOnStateChangesAndFiltersStatsNoise() async throws {
        let monitor = makeMonitor()
        try writePlayerStatus(currentFile: "a.mp4")
        try writeWorkerStatus()
        _ = await monitor.refreshOnce() // baseline, no events yet
        XCTAssertTrue(logEngine.compactEntries(source: .player).isEmpty)
        XCTAssertTrue(logEngine.compactEntries(source: .worker).isEmpty)

        try writePlayerStatus(currentFile: "b.mp4")
        try writeWorkerStatus(reachable: false, error: "ECONNREFUSED",
                              activeJob: ["id": "j1", "jobType": "beitrag", "startedAt": iso(clock.value)])
        _ = await monitor.refreshOnce()

        let playerEvents = logEngine.compactEntries(source: .player).map(\.message)
        XCTAssertEqual(playerEvents, ["Wiedergabe gewechselt: b.mp4"])
        let workerEvents = logEngine.compactEntries(source: .worker)
        XCTAssertTrue(workerEvents.contains { $0.message.contains("Render-Job gestartet") && $0.message.contains("j1") })
        XCTAssertTrue(workerEvents.contains { $0.level == .warning && $0.message.contains("Server nicht erreichbar") })

        try writeWorkerStatus(reachable: true, lastCompleted: ["id": "j1", "jobType": "beitrag",
                                                               "finishedAt": iso(clock.value), "ok": true])
        _ = await monitor.refreshOnce()
        let after = logEngine.compactEntries(source: .worker).map(\.message)
        XCTAssertTrue(after.contains { $0.contains("Render-Job fertig") && $0.contains("j1") })
        XCTAssertTrue(after.contains { $0.contains("Server erreichbar") })

        try writePlayerStatus(sinkKind: "null", ndiActive: false, currentFile: "b.mp4")
        _ = await monitor.refreshOnce()
        XCTAssertTrue(logEngine.compactEntries(source: .player).map(\.message).contains { $0.contains("NullSink") })
    }

    func testForwardsWarningsAndErrorsFromTailedLogsRedactedWithoutStatsLines() async throws {
        let secret = "worker-secret-token"
        let monitor = makeMonitor(redactor: SecretRedactor(secrets: [secret]))
        _ = await monitor.refreshOnce()

        try appendLog(paths.playerLogURL, """
        {"blackFrames":0,"current":"error.mp4","maxSliceMs":1.5,"repeated":0,"sent":10,"skippedFiles":0,"t":"2026-12-17T10:00:00Z"}
        wall-player: could not load fallbackImage at /x.png

        """)
        try appendLog(paths.workerLogURL, "WARN heartbeat slow\nFehler: Upload fehlgeschlagen mit \(secret)\nwall-worker gestartet\n")
        _ = await monitor.refreshOnce()

        let playerCompact = logEngine.compactEntries(source: .player)
        XCTAssertEqual(playerCompact.map(\.level), [.error])
        XCTAssertTrue(playerCompact[0].message.contains("could not load fallbackImage"))
        let playerRaw = logEngine.rawEntries(source: .player)
        XCTAssertEqual(playerRaw.count, 1, "stats line is filtered from compact and raw")

        let workerCompact = logEngine.compactEntries(source: .worker)
        XCTAssertEqual(workerCompact.map(\.level), [.warning, .error])
        XCTAssertFalse(workerCompact.map(\.message).joined().contains(secret))
        XCTAssertEqual(logEngine.rawEntries(source: .worker).count, 3)

        // Lines are forwarded once.
        _ = await monitor.refreshOnce()
        XCTAssertEqual(logEngine.compactEntries(source: .worker).count, 2)
    }

    func testStartPublishesSnapshotsAndStopCancels() async throws {
        try writePlayerStatus()
        let monitor = RuntimeStatusMonitor(
            paths: paths, logEngine: logEngine, activeInterval: 0.05, backgroundInterval: 0.05,
            now: { Date() }, serviceStatus: { _ in ServiceState(label: "x", runState: .running, detail: "") })
        let received = expectation(description: "snapshot")
        received.assertForOverFulfill = false
        monitor.onSnapshot = { _ in received.fulfill() }
        monitor.start()
        await fulfillment(of: [received], timeout: 5)
        XCTAssertNotNil(monitor.latestSnapshot)
        monitor.stop()
    }
    func testPlayerTelemetryCanBeReadOnItsOwnWithItsTimestamp() throws {
        XCTAssertNil(RuntimeStatusMonitor.readPlayerTelemetry(mediaDirectory: media, now: clock.value))
        try writePlayerStatus(age: 2)
        let player = try XCTUnwrap(RuntimeStatusMonitor.readPlayerTelemetry(mediaDirectory: media, now: clock.value))
        XCTAssertEqual(player.currentFile, "clip.mp4")
        XCTAssertEqual(player.positionSeconds, 12.5)
        XCTAssertTrue(player.isFresh)
        XCTAssertEqual(try XCTUnwrap(player.updatedAt).timeIntervalSince(clock.value), -2, accuracy: 1)
    }

    /// The player stamps whole seconds; the file's modification time supplies the fraction (as in the worker).
    func testPlayerTimestampTakesTheFractionFromTheModificationTime() throws {
        let stamp = Date(timeIntervalSince1970: clock.value.timeIntervalSince1970.rounded(.down) - 5)
        func updatedAt(modifiedAfter offset: TimeInterval) throws -> Date? {
            try writeJSON(["updatedAt": iso(stamp)], to: ".player-status.json")
            try FileManager.default.setAttributes([.modificationDate: stamp.addingTimeInterval(offset)],
                                                  ofItemAtPath: media.appendingPathComponent(".player-status.json").path)
            return RuntimeStatusMonitor.readPlayerTelemetry(mediaDirectory: media, now: clock.value)?.updatedAt
        }
        XCTAssertEqual(try XCTUnwrap(updatedAt(modifiedAfter: 0.4)).timeIntervalSince(stamp), 0.4, accuracy: 0.01)
        XCTAssertEqual(try updatedAt(modifiedAfter: 3), stamp, "copied or touched later")
        XCTAssertEqual(try updatedAt(modifiedAfter: -3), stamp)
    }

    // MARK: - Render jobs and bezel

    func testDecodesRichRenderJobTelemetry() async throws {
        try writeJSON([
            "updatedAt": iso(clock.value), "serverReachable": true,
            "activeJob": ["id": "b1", "jobType": "beitrag", "title": "Mein Beitrag",
                          "startedAt": iso(clock.value), "progress": 42],
            "recentJobs": [["id": "b0", "jobType": "beitrag", "title": "Alter Beitrag",
                            "finishedAt": iso(clock.value), "ok": true, "error": NSNull()]],
            "queuedJobs": [["id": "b2", "jobType": "beitrag", "title": "Nächster Beitrag", "status": "geplant",
                            "sofortRendern": true, "fortschritt": 0, "fehler": NSNull()]],
            "failedJobs": [["id": "b3", "jobType": "instagram_story", "title": "@hsbi", "status": "fehler",
                            "fortschritt": 0, "fehler": "ffmpeg error"]],
            "renderWindow": ["start": "01:00", "end": "06:00"],
        ], to: ".worker-status.json")

        let snapshot = await makeMonitor().refreshOnce()
        let worker = try XCTUnwrap(snapshot.worker)

        XCTAssertEqual(worker.activeJob?.title, "Mein Beitrag")
        XCTAssertEqual(worker.activeJob?.progress, 42)
        XCTAssertNotNil(worker.activeJob?.startedAt)
        XCTAssertEqual(worker.activeJobDescription, "Mein Beitrag")
        XCTAssertEqual(worker.queuedJobs.map(\.title), ["Nächster Beitrag"])
        XCTAssertEqual(worker.queuedJobs.first?.sofortRendern, true)
        XCTAssertEqual(worker.failedJobs.first?.jobType, .instagramStory)
        XCTAssertEqual(worker.failedJobs.first?.error, "ffmpeg error")
        XCTAssertEqual(worker.recentJobs.map(\.id), ["b0"])
        XCTAssertEqual(worker.renderWindow, "01:00–06:00")
    }

    func testLegacyWorkerStatusFallsBackToDefaults() async throws {
        try writeWorkerStatus(lastCompleted: ["id": "b0", "jobType": "beitrag",
                                              "finishedAt": iso(clock.value), "ok": false])

        let snapshot = await makeMonitor().refreshOnce()
        let worker = try XCTUnwrap(snapshot.worker)

        XCTAssertNil(worker.activeJob)
        XCTAssertEqual(worker.queuedJobs, [])
        XCTAssertEqual(worker.failedJobs, [])
        XCTAssertNil(worker.renderWindow)
        XCTAssertEqual(worker.recentJobs.count, 1)
        XCTAssertEqual(worker.recentJobs.first?.title, "b0")
        XCTAssertEqual(worker.recentJobs.first?.ok, false)
        XCTAssertNil(worker.recentJobs.first?.error)
    }

    func testRedactsTokensInJobTitlesAndErrors() async throws {
        let secret = "tok-1234567890-secret"
        try writeJSON([
            "updatedAt": iso(clock.value),
            "activeJob": ["id": "a", "jobType": "beitrag", "title": "Titel \(secret)"],
            "queuedJobs": [["id": secret, "jobType": "beitrag"]],
            "failedJobs": [["id": "f", "title": "x \(secret)", "fehler": "HTTP 401 \(secret)"]],
            "recentJobs": [["id": "r", "title": secret, "ok": false, "error": "bad \(secret)"]],
        ], to: ".worker-status.json")

        let snapshot = await makeMonitor(redactor: SecretRedactor(secrets: [secret])).refreshOnce()
        let worker = try XCTUnwrap(snapshot.worker)

        XCTAssertFalse(String(describing: worker).contains(secret))
        XCTAssertEqual(worker.queuedJobs.first?.title, SecretRedactor.placeholder)
    }

    func testReadsAndClampsBezelFromPlaylist() async throws {
        let monitor = makeMonitor()
        var snapshot = await monitor.refreshOnce()
        XCTAssertEqual(snapshot.bezelPx, 99, "no playlist.json")

        for (stored, expected) in [(120, 120), (0, 0), (-5, 0), (9000, 500)] {
            try writeJSON(["items": [], "calibration": ["bezelPx": stored]], to: "playlist.json")
            snapshot = await monitor.refreshOnce()
            XCTAssertEqual(snapshot.bezelPx, expected)
        }

        try writeJSON(["items": []], to: "playlist.json")
        snapshot = await monitor.refreshOnce()
        XCTAssertEqual(snapshot.bezelPx, 99)
    }
}
