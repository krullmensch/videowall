import Foundation

public enum OverallHealth: String, Equatable, Sendable {
    case healthy, warning, error
}

public enum PlayerSinkKind: String, Codable, Equatable, Sendable {
    case ndi, null, simulation, unknown

    /// Label of a running output; a simulation must never look like real NDI.
    public var activeLabel: String { self == .simulation ? "NDI aktiv (Simulation)" : "NDI aktiv" }
}

public struct PlayerTelemetry: Equatable, Sendable {
    public let currentFile: String?
    public let positionSeconds: Double
    /// Only `true` for a fresh status: a stale file can no longer vouch for running NDI senders.
    public let ndiActive: Bool
    public internal(set) var sinkKind: PlayerSinkKind
    public let calibrationActive: Bool
    public let sent: Int
    public let repeated: Int
    public let skippedFiles: Int
    public let blackFrames: Int
    public let isFresh: Bool
    /// When the status was written; `nil` if it carries no readable timestamp.
    public let updatedAt: Date?

    public init(currentFile: String?, positionSeconds: Double, ndiActive: Bool, sinkKind: PlayerSinkKind,
                calibrationActive: Bool, sent: Int, repeated: Int, skippedFiles: Int, blackFrames: Int,
                isFresh: Bool, updatedAt: Date? = nil) {
        self.currentFile = currentFile
        self.positionSeconds = positionSeconds
        self.ndiActive = ndiActive
        self.sinkKind = sinkKind
        self.calibrationActive = calibrationActive
        self.sent = sent
        self.repeated = repeated
        self.skippedFiles = skippedFiles
        self.blackFrames = blackFrames
        self.isFresh = isFresh
        self.updatedAt = updatedAt
    }
}

public enum RenderJobKind: String, Codable, Equatable, Sendable {
    case beitrag, instagramStory = "instagram_story", unknown

    public var displayName: String {
        switch self {
        case .beitrag: return "Beitrag"
        case .instagramStory: return "Instagram Story"
        case .unknown: return "Job"
        }
    }
}

/// Text fields of all render jobs are already passed through `SecretRedactor`; `progress` is 0...100.
public struct ActiveRenderJob: Equatable, Sendable {
    public let id: String
    public let jobType: RenderJobKind
    public let title: String
    public let startedAt: Date?
    public let progress: Double?

    public init(id: String, jobType: RenderJobKind, title: String, startedAt: Date?, progress: Double?) {
        self.id = id
        self.jobType = jobType
        self.title = title
        self.startedAt = startedAt
        self.progress = progress
    }
}

public struct QueuedRenderJob: Equatable, Sendable {
    public let id: String
    public let jobType: RenderJobKind
    public let title: String
    public let status: String
    public let sofortRendern: Bool
    public let progress: Double?
    public let error: String?

    public init(id: String, jobType: RenderJobKind, title: String, status: String, sofortRendern: Bool,
                progress: Double?, error: String?) {
        self.id = id
        self.jobType = jobType
        self.title = title
        self.status = status
        self.sofortRendern = sofortRendern
        self.progress = progress
        self.error = error
    }
}

public struct CompletedRenderJob: Equatable, Sendable {
    public let id: String
    public let jobType: RenderJobKind
    public let title: String
    public let finishedAt: Date?
    public let ok: Bool
    public let error: String?

    public init(id: String, jobType: RenderJobKind, title: String, finishedAt: Date?, ok: Bool, error: String?) {
        self.id = id
        self.jobType = jobType
        self.title = title
        self.finishedAt = finishedAt
        self.ok = ok
        self.error = error
    }
}

public struct WorkerTelemetry: Equatable, Sendable {
    public let serverReachable: Bool
    public let lastHeartbeatOkAt: Date?
    /// Already passed through `SecretRedactor`; `wall-worker` writes it unredacted.
    public let lastServerError: String?
    public let activeJobDescription: String?
    public let isFresh: Bool
    public let activeJob: ActiveRenderJob?
    public let queuedJobs: [QueuedRenderJob]
    public let failedJobs: [QueuedRenderJob]
    public let recentJobs: [CompletedRenderJob]
    /// Night render window such as `01:00–06:00`.
    public let renderWindow: String?

    public init(serverReachable: Bool, lastHeartbeatOkAt: Date?, lastServerError: String?,
                activeJobDescription: String?, isFresh: Bool, activeJob: ActiveRenderJob? = nil,
                queuedJobs: [QueuedRenderJob] = [], failedJobs: [QueuedRenderJob] = [],
                recentJobs: [CompletedRenderJob] = [], renderWindow: String? = nil) {
        self.activeJob = activeJob
        self.queuedJobs = queuedJobs
        self.failedJobs = failedJobs
        self.recentJobs = recentJobs
        self.renderWindow = renderWindow
        self.serverReachable = serverReachable
        self.lastHeartbeatOkAt = lastHeartbeatOkAt
        self.lastServerError = lastServerError
        self.activeJobDescription = activeJobDescription
        self.isFresh = isFresh
    }
}

public struct RuntimeSnapshot: Equatable, Sendable {
    public static let defaultBezelPx = 99
    public let playerService: ServiceState
    public let workerService: ServiceState
    public let player: PlayerTelemetry?
    public let worker: WorkerTelemetry?
    public let playlistCount: Int
    public let playlistRevision: Int
    /// `laufzeitbalken` from `playlist.json`; on when the field or the file is missing.
    public let progressBarEnabled: Bool
    /// `calibration.bezelPx` from `playlist.json`: gap between two monitors in wall pixels.
    public let bezelPx: Int
    public let mediaUsedBytes: UInt64
    public let diskFreeBytes: UInt64
    public let previewImageData: Data?
    public let previewModifiedAt: Date?
    public let overallHealth: OverallHealth
    public let statusSummary: String

    public init(playerService: ServiceState, workerService: ServiceState, player: PlayerTelemetry?,
                worker: WorkerTelemetry?, playlistCount: Int, playlistRevision: Int, mediaUsedBytes: UInt64,
                diskFreeBytes: UInt64, previewImageData: Data?, previewModifiedAt: Date?,
                overallHealth: OverallHealth, statusSummary: String, progressBarEnabled: Bool = true,
                bezelPx: Int = RuntimeSnapshot.defaultBezelPx) {
        self.bezelPx = bezelPx
        self.playerService = playerService
        self.workerService = workerService
        self.player = player
        self.worker = worker
        self.playlistCount = playlistCount
        self.playlistRevision = playlistRevision
        self.progressBarEnabled = progressBarEnabled
        self.mediaUsedBytes = mediaUsedBytes
        self.diskFreeBytes = diskFreeBytes
        self.previewImageData = previewImageData
        self.previewModifiedAt = previewModifiedAt
        self.overallHealth = overallHealth
        self.statusSummary = statusSummary
    }
}

/// Polls the launchd services, the status files in the media directory and the player/worker logs.
/// Everything is local and read-only; a missing, corrupt or stale file degrades the snapshot, it never throws.
/// Poll interval: `activeInterval` while a window/popover is visible, `backgroundInterval` otherwise (only the
/// traffic-light status is needed then, so the preview image is neither read nor decoded).
public final class RuntimeStatusMonitor: @unchecked Sendable {
    public static let statusMaxAge: TimeInterval = 30
    static let mediaSizeCacheSeconds: TimeInterval = 60
    /// How far back the sink fallback looks into `wall-player.log` for the latest start.
    static let sinkFallbackLogBytes = 256 * 1024

    public let activeInterval: TimeInterval
    public let backgroundInterval: TimeInterval

    private let paths: ControlPaths
    private let logEngine: LogEngine
    private let tailer: LogFileTailer
    private let now: @Sendable () -> Date
    private let serviceStatus: @Sendable (String) async -> ServiceState

    private let lock = NSLock()
    private var redactor: SecretRedactor
    private var foregroundActive = false
    private var loopTask: Task<Void, Never>?
    private var storedLatest: RuntimeSnapshot?
    private var storedHandler: (@Sendable (RuntimeSnapshot) -> Void)?

    // Event baselines (the first fresh observation is a baseline, not an event).
    private var seenPlayerStatus = false
    private var lastCurrentFile: String?
    private var lastSinkKind: PlayerSinkKind = .unknown
    private var seenWorkerStatus = false
    private var lastActiveJobID: String?
    private var lastServerReachable = false

    private var previewCache: (data: Data, modifiedAt: Date)?
    private var mediaSizeCache: (bytes: UInt64, at: Date)?
    private var sinkFallbackCache: (size: UInt64, modifiedAt: Date, kind: PlayerSinkKind)?

    public convenience init(paths: ControlPaths, serviceManager: ServiceManager, logEngine: LogEngine,
                            redactor: SecretRedactor = SecretRedactor(),
                            activeInterval: TimeInterval = 2, backgroundInterval: TimeInterval = 25) {
        self.init(paths: paths, logEngine: logEngine, redactor: redactor,
                  activeInterval: activeInterval, backgroundInterval: backgroundInterval,
                  now: { Date() }, serviceStatus: { await serviceManager.status(label: $0) })
    }

    init(paths: ControlPaths, logEngine: LogEngine, redactor: SecretRedactor = SecretRedactor(),
         activeInterval: TimeInterval = 2, backgroundInterval: TimeInterval = 25,
         now: @escaping @Sendable () -> Date,
         serviceStatus: @escaping @Sendable (String) async -> ServiceState) {
        self.paths = paths
        self.logEngine = logEngine
        self.redactor = redactor
        self.tailer = LogFileTailer(redactor: redactor)
        self.activeInterval = activeInterval
        self.backgroundInterval = backgroundInterval
        self.now = now
        self.serviceStatus = serviceStatus
    }

    // MARK: - Public control

    public var latestSnapshot: RuntimeSnapshot? {
        lock.lock(); defer { lock.unlock() }
        return storedLatest
    }

    /// Called after every poll of `start()` (not for manual `refreshOnce()` calls), on an arbitrary thread.
    public var onSnapshot: (@Sendable (RuntimeSnapshot) -> Void)? {
        get { lock.lock(); defer { lock.unlock() }; return storedHandler }
        set { lock.lock(); storedHandler = newValue; lock.unlock() }
    }

    /// Call with `true` while the main window or the menu bar popover is visible.
    public func setForegroundActive(_ active: Bool) {
        lock.lock()
        let changed = foregroundActive != active
        foregroundActive = active
        let running = loopTask != nil
        lock.unlock()
        if changed && running { restartLoop() } // pick up the new interval immediately
    }

    public func updateRedactor(_ redactor: SecretRedactor) {
        lock.lock(); defer { lock.unlock() }
        self.redactor = redactor
        tailer.updateRedactor(redactor)
    }

    public func start() {
        lock.lock(); defer { lock.unlock() }
        guard loopTask == nil else { return }
        loopTask = makeLoop()
    }

    public func stop() {
        lock.lock()
        let task = loopTask
        loopTask = nil
        lock.unlock()
        task?.cancel()
    }

    private func restartLoop() {
        lock.lock()
        let old = loopTask
        loopTask = makeLoop()
        lock.unlock()
        old?.cancel()
    }

    /// Lock must be held.
    private func makeLoop() -> Task<Void, Never> {
        Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                let snapshot = await self.refreshOnce()
                if Task.isCancelled { return }
                self.onSnapshot?(snapshot)
                let interval = self.currentInterval()
                try? await Task.sleep(nanoseconds: UInt64(max(0.01, interval) * 1_000_000_000))
            }
        }
    }

    private func currentInterval() -> TimeInterval {
        lock.lock(); defer { lock.unlock() }
        return foregroundActive ? activeInterval : backgroundInterval
    }

    // MARK: - Polling

    public func refreshOnce() async -> RuntimeSnapshot {
        async let playerService = serviceStatus(ControlPaths.playerLabel)
        async let workerService = serviceStatus(ControlPaths.workerLabel)
        let services = await (playerService, workerService)
        return captureSnapshot(playerService: services.0, workerService: services.1)
    }

    /// Synchronous so the lock is never held in an async context; serialises overlapping refreshes.
    private func captureSnapshot(playerService: ServiceState, workerService: ServiceState) -> RuntimeSnapshot {
        lock.lock(); defer { lock.unlock() }
        let snapshot = buildSnapshot(playerService: playerService, workerService: workerService)
        storedLatest = snapshot
        return snapshot
    }

    // MARK: - Snapshot (lock held)

    private func buildSnapshot(playerService: ServiceState, workerService: ServiceState) -> RuntimeSnapshot {
        let current = now()
        let media = paths.mediaDirectory
        forwardLogLines(source: .player, url: paths.playerLogURL)
        forwardLogLines(source: .worker, url: paths.workerLogURL)

        let player = readPlayer(media.appendingPathComponent(".player-status.json"), now: current)
        let worker = readWorker(media.appendingPathComponent(".worker-status.json"), now: current)
        emitPlayerEvents(player)
        emitWorkerEvents(worker)

        let playlist = readPlaylist(media.appendingPathComponent("playlist.json"))
        let preview = foregroundActive ? loadPreview(media.appendingPathComponent(".player-preview.jpg")) : nil
        let (health, summary) = evaluate(playerService: playerService, workerService: workerService,
                                         player: player?.telemetry, worker: worker?.telemetry)
        return RuntimeSnapshot(
            playerService: playerService, workerService: workerService,
            player: player?.telemetry, worker: worker?.telemetry,
            playlistCount: playlist.count, playlistRevision: playlist.revision,
            mediaUsedBytes: mediaUsedBytes(media, now: current), diskFreeBytes: diskFreeBytes(media),
            previewImageData: preview?.data, previewModifiedAt: preview?.modifiedAt,
            overallHealth: health, statusSummary: summary,
            progressBarEnabled: playlist.progressBarEnabled, bezelPx: playlist.bezelPx)
    }

    // MARK: Status files

    private struct PlayerStatusFile: Decodable {
        var updatedAt: String?
        var currentFile: String?
        var positionSeconds: Double?
        var ndiActive: Bool?
        var calibrationActive: Bool?
        var sent: Int?
        var repeated: Int?
        var skippedFiles: Int?
        var blackFrames: Int?
        var sinkKind: String?
    }

    /// Superset of the active, queued, failed and completed job objects; older workers omit most fields.
    private struct WorkerJobFile: Decodable {
        var id: String?
        var jobType: String?
        var title: String?
        var startedAt: String?
        var finishedAt: String?
        var progress: Double?
        var fortschritt: Double?
        var status: String?
        var sofortRendern: Bool?
        var ok: Bool?
        var error: String?
        var fehler: String?
    }

    private struct RenderWindowFile: Decodable {
        var start: String?
        var end: String?
    }

    private struct WorkerStatusFile: Decodable {
        var updatedAt: String?
        var serverReachable: Bool?
        var lastHeartbeatOkAt: String?
        var lastServerError: String?
        var activeJob: WorkerJobFile?
        var lastCompletedJob: WorkerJobFile?
        var recentJobs: [WorkerJobFile]?
        var queuedJobs: [WorkerJobFile]?
        var failedJobs: [WorkerJobFile]?
        var renderWindow: RenderWindowFile?
    }

    private struct PlayerRead {
        let telemetry: PlayerTelemetry
    }

    private struct WorkerRead {
        let telemetry: WorkerTelemetry
        let activeJob: WorkerJobFile?
        let lastCompletedJob: WorkerJobFile?
    }

    /// `nil` for a missing, unreadable or wrongly shaped file (e.g. caught mid-write by a non-atomic writer).
    private static func decode<T: Decodable>(_ type: T.Type, at url: URL) -> T? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(T.self, from: data)
    }

    /// Reads only `.player-status.json`, for callers that need it more often than the poll interval.
    /// Without the log fallback for `sinkKind`.
    public static func readPlayerTelemetry(mediaDirectory: URL, now: Date) -> PlayerTelemetry? {
        let url = mediaDirectory.appendingPathComponent(".player-status.json")
        guard let status = decode(PlayerStatusFile.self, at: url) else { return nil }
        var updated = status.updatedAt.flatMap(InstallerPipeline.parseISODate)
        let fresh = updated.map { abs(now.timeIntervalSince($0)) <= Self.statusMaxAge } ?? false
        // The player stamps whole seconds; the modification time of the same write is more precise.
        if let stamp = updated,
           let modified = (try? FileManager.default.attributesOfItem(atPath: url.path))?[.modificationDate] as? Date,
           modified >= stamp, modified < stamp.addingTimeInterval(1) {
            updated = modified
        }
        let sink = status.sinkKind.flatMap(PlayerSinkKind.init(rawValue:)) ?? .unknown
        return PlayerTelemetry(
            currentFile: status.currentFile, positionSeconds: status.positionSeconds ?? 0,
            ndiActive: fresh && (status.ndiActive ?? false), sinkKind: sink,
            calibrationActive: status.calibrationActive ?? false, sent: status.sent ?? 0,
            repeated: status.repeated ?? 0, skippedFiles: status.skippedFiles ?? 0,
            blackFrames: status.blackFrames ?? 0, isFresh: fresh, updatedAt: updated)
    }

    private func readPlayer(_ url: URL, now: Date) -> PlayerRead? {
        guard var telemetry = Self.readPlayerTelemetry(mediaDirectory: url.deletingLastPathComponent(), now: now)
        else { return nil }
        if telemetry.sinkKind == .unknown { telemetry.sinkKind = sinkKindFromPlayerLog() }
        return PlayerRead(telemetry: telemetry)
    }

    private func readWorker(_ url: URL, now: Date) -> WorkerRead? {
        guard let status = Self.decode(WorkerStatusFile.self, at: url) else { return nil }
        let updated = status.updatedAt.flatMap(InstallerPipeline.parseISODate)
        let fresh = updated.map { abs(now.timeIntervalSince($0)) <= Self.statusMaxAge } ?? false
        let job = status.activeJob
        let active = job.map { job in
            ActiveRenderJob(id: redactor.redact(job.id ?? ""), jobType: Self.kind(job), title: title(job),
                            startedAt: job.startedAt.flatMap(InstallerPipeline.parseISODate),
                            progress: Self.percent(job.progress ?? job.fortschritt))
        }
        // Without a title the description stays `<jobType> <id>`, as older workers produced it.
        let description = job.map { job in
            Self.nonEmpty(job.title) ?? [job.jobType, job.id].compactMap { $0 }.joined(separator: " ")
        }.flatMap { $0.isEmpty ? nil : redactor.redact($0) }
        let recent = status.recentJobs ?? status.lastCompletedJob.map { [$0] } ?? []
        var window: String?
        if let start = Self.nonEmpty(status.renderWindow?.start), let end = Self.nonEmpty(status.renderWindow?.end) {
            window = redactor.redact("\(start)–\(end)")
        }
        return WorkerRead(
            telemetry: WorkerTelemetry(
                serverReachable: status.serverReachable ?? false,
                lastHeartbeatOkAt: status.lastHeartbeatOkAt.flatMap(InstallerPipeline.parseISODate),
                lastServerError: status.lastServerError.map { redactor.redact($0) },
                activeJobDescription: description, isFresh: fresh, activeJob: active,
                queuedJobs: (status.queuedJobs ?? []).map { queued($0) },
                failedJobs: (status.failedJobs ?? []).map { queued($0, defaultStatus: "fehler") },
                recentJobs: recent.map { completed($0) }, renderWindow: window),
            activeJob: job, lastCompletedJob: status.lastCompletedJob)
    }

    private func queued(_ job: WorkerJobFile, defaultStatus: String = "geplant") -> QueuedRenderJob {
        QueuedRenderJob(id: redactor.redact(job.id ?? ""), jobType: Self.kind(job), title: title(job),
                        status: redactor.redact(job.status ?? defaultStatus),
                        sofortRendern: job.sofortRendern ?? false,
                        progress: Self.percent(job.fortschritt ?? job.progress), error: errorText(job))
    }

    private func completed(_ job: WorkerJobFile) -> CompletedRenderJob {
        CompletedRenderJob(id: redactor.redact(job.id ?? ""), jobType: Self.kind(job), title: title(job),
                           finishedAt: job.finishedAt.flatMap(InstallerPipeline.parseISODate),
                           ok: job.ok ?? true, error: errorText(job))
    }

    private func title(_ job: WorkerJobFile) -> String {
        redactor.redact(Self.nonEmpty(job.title) ?? job.id ?? "")
    }

    private func errorText(_ job: WorkerJobFile) -> String? {
        Self.nonEmpty(job.error ?? job.fehler).map { redactor.redact($0) }
    }

    private static func kind(_ job: WorkerJobFile) -> RenderJobKind {
        job.jobType.flatMap(RenderJobKind.init(rawValue:)) ?? .unknown
    }

    private static func percent(_ value: Double?) -> Double? {
        value.map { min(max($0, 0), 100) }
    }

    private static func nonEmpty(_ value: String?) -> String? {
        guard let value, !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return value
    }

    private func readPlaylist(_ url: URL) -> (count: Int, revision: Int, progressBarEnabled: Bool, bezelPx: Int) {
        guard let data = try? Data(contentsOf: url),
              let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        else { return (0, 0, true, RuntimeSnapshot.defaultBezelPx) }
        let bezel = ((object["calibration"] as? [String: Any])?["bezelPx"] as? NSNumber)?.intValue
        return ((object["items"] as? [Any])?.count ?? 0, (object["revision"] as? Int) ?? 0,
                (object["laufzeitbalken"] as? Bool) ?? true,
                min(max(bezel ?? RuntimeSnapshot.defaultBezelPx, 0), 500))
    }

    // MARK: Sink fallback for older player binaries

    /// Older `wall-player` binaries have no `sinkKind`. They print the NullSink warning right before
    /// `wall-player: starting`, so the latest start decides: warning before it → null, none → ndi.
    private func sinkKindFromPlayerLog() -> PlayerSinkKind {
        let url = paths.playerLogURL
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
              let size = (attributes[.size] as? NSNumber)?.uint64Value,
              let modified = attributes[.modificationDate] as? Date else { return .unknown }
        if let cache = sinkFallbackCache, cache.size == size, cache.modifiedAt == modified { return cache.kind }

        var kind = PlayerSinkKind.unknown
        if let handle = try? FileHandle(forReadingFrom: url) {
            defer { try? handle.close() }
            let window = UInt64(Self.sinkFallbackLogBytes)
            try? handle.seek(toOffset: size > window ? size - window : 0)
            let text = String(decoding: (try? handle.readToEnd()) ?? Data(), as: UTF8.self)
            var warned = false
            for line in text.split(separator: "\n") {
                if line.contains("NullSink") {
                    warned = true
                } else if line.contains("wall-player: starting") {
                    kind = warned ? .null : .ndi
                    warned = false
                }
            }
        }
        sinkFallbackCache = (size, modified, kind)
        return kind
    }

    // MARK: Preview, sizes

    private func loadPreview(_ url: URL) -> (data: Data, modifiedAt: Date)? {
        guard let modified = (try? FileManager.default.attributesOfItem(atPath: url.path))?[.modificationDate] as? Date
        else {
            previewCache = nil
            return nil
        }
        if let cache = previewCache, cache.modifiedAt == modified { return cache }
        guard let data = try? Data(contentsOf: url) else { return previewCache }
        previewCache = (data, modified)
        return previewCache
    }

    private func mediaUsedBytes(_ directory: URL, now: Date) -> UInt64 {
        if let cache = mediaSizeCache, now.timeIntervalSince(cache.at) < Self.mediaSizeCacheSeconds,
           now >= cache.at { return cache.bytes }
        var total: UInt64 = 0
        if let enumerator = FileManager.default.enumerator(
            at: directory, includingPropertiesForKeys: [.fileSizeKey, .isRegularFileKey]) {
            for case let url as URL in enumerator {
                guard let values = try? url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey]),
                      values.isRegularFile == true else { continue }
                total += UInt64(values.fileSize ?? 0)
            }
        }
        mediaSizeCache = (total, now)
        return total
    }

    private func diskFreeBytes(_ directory: URL) -> UInt64 {
        let attributes = try? FileManager.default.attributesOfFileSystem(forPath: directory.path)
        return (attributes?[.systemFreeSize] as? NSNumber)?.uint64Value ?? 0
    }

    // MARK: Log events

    private func forwardLogLines(source: LogSource, url: URL) {
        for line in tailer.readNewLines(from: url) {
            guard let level = LogFileTailer.level(for: line) else { continue } // periodic stats noise
            logEngine.appendRaw(source: source, level: level, line: line)
            if level == .warning || level == .error {
                logEngine.appendCompact(source: source, level: level, message: line)
            }
        }
    }

    private func emitPlayerEvents(_ read: PlayerRead?) {
        guard let player = read?.telemetry, player.isFresh else { return }
        defer {
            seenPlayerStatus = true
            lastCurrentFile = player.currentFile
            lastSinkKind = player.sinkKind
        }
        guard seenPlayerStatus else { return }
        if let file = player.currentFile, file != lastCurrentFile {
            logEngine.appendCompact(source: .player, level: .info, message: "Wiedergabe gewechselt: \(file)")
        }
        if player.sinkKind != lastSinkKind {
            switch player.sinkKind {
            case .ndi: logEngine.appendCompact(source: .player, level: .info, message: "NDI aktiv (WALL-1..3)")
            case .null:
                logEngine.appendCompact(source: .player, level: .warning,
                                        message: "NullSink: Player läuft ohne NDI SDK, Frames werden verworfen")
            case .simulation:
                logEngine.appendCompact(source: .player, level: .info,
                                        message: "NDI aktiv (Simulation): Ausgabe nur im Fenster, kein NDI")
            case .unknown: break
            }
        }
    }

    private func emitWorkerEvents(_ read: WorkerRead?) {
        guard let read, read.telemetry.isFresh else { return }
        let worker = read.telemetry
        let activeID = read.activeJob?.id
        defer {
            seenWorkerStatus = true
            lastActiveJobID = activeID
            lastServerReachable = worker.serverReachable
        }
        guard seenWorkerStatus else { return }
        if let activeID, activeID != lastActiveJobID {
            logEngine.appendCompact(source: .worker, level: .info,
                                    message: "Render-Job gestartet: \(worker.activeJobDescription ?? redactor.redact(activeID))")
        } else if activeID == nil, let finished = lastActiveJobID {
            let completed = read.lastCompletedJob?.id == finished ? read.lastCompletedJob : nil
            let name = redactor.redact(finished)
            if completed?.ok == false {
                logEngine.appendCompact(source: .worker, level: .warning, message: "Render-Job fehlgeschlagen: \(name)")
            } else {
                logEngine.appendCompact(source: .worker, level: .info, message: "Render-Job fertig: \(name)")
            }
        }
        if worker.serverReachable != lastServerReachable {
            if worker.serverReachable {
                logEngine.appendCompact(source: .worker, level: .info, message: "Server erreichbar")
            } else {
                let reason = worker.lastServerError.map { ": \($0)" } ?? ""
                logEngine.appendCompact(source: .worker, level: .warning, message: "Server nicht erreichbar\(reason)")
            }
        }
    }

    // MARK: Health

    private func evaluate(playerService: ServiceState, workerService: ServiceState,
                          player: PlayerTelemetry?, worker: WorkerTelemetry?) -> (OverallHealth, String) {
        var errors: [String] = []
        var warnings: [String] = []

        if playerService.runState == .crashLoop { errors.append("Player stürzt wiederholt ab") }
        if workerService.runState == .crashLoop { errors.append("Worker stürzt wiederholt ab") }
        if playerService.runState != .running, playerService.runState != .crashLoop {
            warnings.append("Player \(playerService.runState == .notInstalled ? "nicht installiert" : "gestoppt")")
        }
        if workerService.runState != .running, workerService.runState != .crashLoop {
            warnings.append("Worker \(workerService.runState == .notInstalled ? "nicht installiert" : "gestoppt")")
        }

        var detail = "Videowand läuft"
        if let player {
            if !player.isFresh {
                warnings.append("Player-Status veraltet")
            } else if player.sinkKind == .null {
                warnings.append("NullSink (kein NDI SDK)")
            } else if !player.ndiActive {
                warnings.append("NDI inaktiv")
            } else if player.sinkKind == .simulation {
                // Nothing reaches the wall, so the traffic light must not be green.
                warnings.append(player.sinkKind.activeLabel)
            } else {
                detail += " · \(player.sinkKind.activeLabel)"
            }
        } else if playerService.runState == .running {
            warnings.append("Player-Status fehlt")
        }
        // A missing worker status is fine (older worker build); a stale one on a running worker is not.
        if let worker, workerService.runState == .running {
            if !worker.isFresh {
                warnings.append("Worker-Status veraltet")
            } else if !worker.serverReachable {
                warnings.append("Server nicht erreichbar")
            }
        }

        if !errors.isEmpty { return (.error, (errors + warnings).joined(separator: " · ")) }
        if !warnings.isEmpty { return (.warning, warnings.joined(separator: " · ")) }
        return (.healthy, detail)
    }
}
