import AVFoundation
import CoreVideo
import Foundation
import QuartzCore

/// Drives the engine at the output frame rate.
public protocol TickSource: AnyObject {
    func start(fps: Int, handler: @escaping (_ tickIndex: Int64) -> Void)
    func stop()
}

/// Real-time tick source backed by a strict `DispatchSourceTimer` on its own high-priority queue.
public final class DispatchTickSource: TickSource {
    private let queue = DispatchQueue(label: "wall-player.ticks", qos: .userInteractive)
    private let lock = NSLock()
    private var timer: DispatchSourceTimer?

    public init() {}

    public func start(fps: Int, handler: @escaping (_ tickIndex: Int64) -> Void) {
        precondition(fps > 0, "fps must be positive")
        lock.lock(); defer { lock.unlock() }
        guard timer == nil else { return }

        let interval = DispatchTimeInterval.nanoseconds(1_000_000_000 / fps)
        let timer = DispatchSource.makeTimerSource(flags: .strict, queue: queue)
        var tickIndex: Int64 = 0
        timer.schedule(deadline: .now(), repeating: interval, leeway: .nanoseconds(0))
        timer.setEventHandler {
            handler(tickIndex)
            tickIndex += 1
        }
        self.timer = timer
        timer.resume()
    }

    public func stop() {
        lock.lock(); defer { lock.unlock() }
        timer?.cancel()
        timer = nil
    }
}

/// Plays the playlist and sends one triple of sliced 1920x1080 frames to the sink on every tick.
///
/// The sink receives exactly one `send` per tick: new frames when the video has advanced, the previous
/// triple again when it has not, and black frames when nothing is playing. All engine state lives on one
/// private serial queue; `stats` can be read from any thread.
public final class PlaybackEngine {
    public static let wallSize = CGSize(width: 3240, height: 1920)
    private static let idleRetrySeconds: CFTimeInterval = 5

    private let config: PlayerConfig
    private let playlist: Playlist
    private let slicer: FrameSlicer
    private let sink: FrameSink
    private let clock: TickSource
    private let queue = DispatchQueue(label: "wall-player.engine", qos: .userInteractive)

    private let player = AVQueuePlayer()
    private var notificationTokens: [NSObjectProtocol] = []
    private var running = false
    /// Incremented by `stop()` so asset validations that finish later are discarded.
    private var generation = 0

    /// Items handed to the player that have not ended yet (current + preloaded), with their outputs.
    private var queued: [(item: AVPlayerItem, output: AVPlayerItemVideoOutput, url: URL)] = []
    private var validating = false
    /// Files that failed validation, keyed by path, size and modification date, so they are counted once.
    private var knownBad: Set<String> = []
    /// URLs skipped since the last playable one; seeing one again means no entry is playable.
    private var skipStreak: Set<URL> = []
    private var retryAt: CFTimeInterval?

    private var lastFrames: [CVPixelBuffer]?
    private let blackFrames: [CVPixelBuffer]
    private var loggedSliceError = false
    private var currentStats = Stats()

    public init(
        config: PlayerConfig,
        playlist: Playlist,
        slicer: FrameSlicer,
        sink: FrameSink,
        clock: TickSource = DispatchTickSource()
    ) {
        self.config = config
        self.playlist = playlist
        self.slicer = slicer
        self.sink = sink
        self.clock = clock
        self.blackFrames = (0..<3).map { _ in PlaybackEngine.makeBlackFrame() }
        // The first slice compiles the CoreImage/Metal pipeline (~100 ms). Do it now so it neither
        // stalls a tick nor shows up in maxSliceMillis.
        _ = try? slicer.slice(PlaybackEngine.makeBlackFrame(width: 3240, height: 1920))

        player.isMuted = true
        player.actionAtItemEnd = .advance
        player.automaticallyWaitsToMinimizeStalling = false
        player.preventsDisplaySleepDuringVideoPlayback = false

        let center = NotificationCenter.default
        notificationTokens.append(center.addObserver(
            forName: .AVPlayerItemDidPlayToEndTime, object: nil, queue: nil
        ) { [weak self] note in
            guard let item = note.object as? AVPlayerItem else { return }
            self?.queue.async { self?.itemEnded(item) }
        })
        notificationTokens.append(center.addObserver(
            forName: .AVPlayerItemFailedToPlayToEndTime, object: nil, queue: nil
        ) { [weak self] note in
            guard let item = note.object as? AVPlayerItem else { return }
            let error = note.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? Error
            self?.queue.async { self?.itemFailed(item, reason: error.map { "\($0)" } ?? "playback failed") }
        })
    }

    deinit {
        clock.stop()
        notificationTokens.forEach(NotificationCenter.default.removeObserver)
    }

    public var stats: Stats {
        queue.sync { currentStats }
    }

    /// Returns the current stats and starts a new interval for `intervalMaxSliceMillis`.
    public func reportStats() -> Stats {
        queue.sync {
            let snapshot = currentStats
            currentStats.intervalMaxSliceMillis = 0
            return snapshot
        }
    }

    public func start() {
        let started: Bool = queue.sync {
            guard !running else { return false }
            running = true
            currentStats = Stats()
            fillQueue()
            return true
        }
        guard started else { return }
        clock.start(fps: config.fps) { [weak self] tickIndex in
            guard let self else { return }
            self.queue.sync { self.tick(tickIndex) }
        }
    }

    public func stop() {
        clock.stop()
        queue.sync {
            guard running else { return }
            running = false
            generation += 1
            player.pause()
            player.removeAllItems()
            queued.removeAll()
            validating = false
            skipStreak.removeAll()
            retryAt = nil
            lastFrames = nil
        }
    }

    // MARK: - Tick (on queue)

    private func tick(_ tickIndex: Int64) {
        guard running else { return }
        let fps = config.fps
        let timecode = tickIndex * 10_000_000 / Int64(fps)

        if let retryAt, CACurrentMediaTime() >= retryAt {
            self.retryAt = nil
            playlist.reload()
            fillQueue()
        }

        if let current = player.currentItem, current.status == .failed {
            itemFailed(current, reason: current.error.map { "\($0)" } ?? "item failed")
        }

        let frames: [CVPixelBuffer]
        let entry = currentEntry()
        currentStats.currentFile = entry?.url.lastPathComponent
        if let entry {
            if let newFrames = copyAndSlice(from: entry.output) {
                frames = newFrames
                lastFrames = newFrames
            } else if let lastFrames {
                frames = lastFrames
                currentStats.repeated += 1
            } else {
                frames = blackFrames
                currentStats.blackFrames += 1
            }
        } else {
            lastFrames = nil
            frames = blackFrames
            currentStats.blackFrames += 1
        }

        currentStats.sent += 1
        sink.send(frames: frames, timecode: timecode, fps: fps)
    }

    private func currentEntry() -> (item: AVPlayerItem, output: AVPlayerItemVideoOutput, url: URL)? {
        guard let current = player.currentItem else { return nil }
        return queued.first { $0.item === current }
    }

    private func copyAndSlice(from output: AVPlayerItemVideoOutput) -> [CVPixelBuffer]? {
        let itemTime = output.itemTime(forHostTime: CACurrentMediaTime())
        guard output.hasNewPixelBuffer(forItemTime: itemTime),
              let pixelBuffer = output.copyPixelBuffer(forItemTime: itemTime, itemTimeForDisplay: nil)
        else { return nil }

        let started = DispatchTime.now().uptimeNanoseconds
        do {
            let frames = try slicer.slice(pixelBuffer)
            let millis = Double(DispatchTime.now().uptimeNanoseconds - started) / 1_000_000
            currentStats.maxSliceMillis = max(currentStats.maxSliceMillis, millis)
            currentStats.intervalMaxSliceMillis = max(currentStats.intervalMaxSliceMillis, millis)
            return frames
        } catch {
            if !loggedSliceError {
                loggedSliceError = true
                log("could not slice frame: \(error)")
            }
            return nil
        }
    }

    // MARK: - Queue management (on queue)

    /// Keeps the current item plus one preloaded item in the player.
    private func fillQueue() {
        guard running, !validating, retryAt == nil, queued.count < 2 else { return }

        while true {
            guard let url = playlist.next() else {
                enterIdle()
                return
            }
            let key = fileKey(url)
            if knownBad.contains(key) {
                if skipStreak.contains(url) {
                    enterIdle()
                    return
                }
                skipStreak.insert(url)
                continue
            }
            validate(url, key: key)
            return
        }
    }

    private func validate(_ url: URL, key: String) {
        validating = true
        let asset = AVURLAsset(url: url)
        let generation = self.generation
        Task { [weak self] in
            let problem = await PlaybackEngine.problem(with: asset)
            guard let self else { return }
            self.queue.async {
                self.finishValidation(url: url, key: key, asset: asset, problem: problem, generation: generation)
            }
        }
    }

    private static func problem(with asset: AVURLAsset) async -> String? {
        do {
            guard let track = try await asset.loadTracks(withMediaType: .video).first else {
                return "no video track"
            }
            let size = try await track.load(.naturalSize)
            guard size == wallSize else {
                return "video is \(Int(size.width))x\(Int(size.height)), expected 3240x1920"
            }
            return nil
        } catch {
            return "not loadable: \(error.localizedDescription)"
        }
    }

    private func finishValidation(url: URL, key: String, asset: AVURLAsset, problem: String?, generation: Int) {
        guard running, generation == self.generation else { return }
        validating = false

        if let problem {
            currentStats.skippedFiles += 1
            knownBad.insert(key)
            log("skipping \(url.lastPathComponent): \(problem)")
            if skipStreak.contains(url) {
                enterIdle()
                return
            }
            skipStreak.insert(url)
        } else {
            skipStreak.removeAll()
            enqueue(url: url, asset: asset)
        }
        fillQueue()
    }

    private func enqueue(url: URL, asset: AVURLAsset) {
        let item = AVPlayerItem(asset: asset)
        let output = AVPlayerItemVideoOutput(pixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
            kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any](),
            kCVPixelBufferMetalCompatibilityKey as String: true,
        ])
        item.add(output)
        queued.append((item, output, url))
        player.insert(item, after: nil)
        if player.rate == 0 {
            player.play()
        }
    }

    private func itemEnded(_ item: AVPlayerItem) {
        guard running, let index = queued.firstIndex(where: { $0.item === item }) else { return }
        queued.remove(at: index)
        playlist.reload()
        fillQueue()
    }

    private func itemFailed(_ item: AVPlayerItem, reason: String) {
        guard running, let index = queued.firstIndex(where: { $0.item === item }) else { return }
        let url = queued[index].url
        queued.remove(at: index)
        player.remove(item)
        currentStats.skippedFiles += 1
        knownBad.insert(fileKey(url))
        log("skipping \(url.lastPathComponent): \(reason)")
        fillQueue()
    }

    /// Nothing playable right now: black frames are sent until the next retry.
    private func enterIdle() {
        skipStreak.removeAll()
        retryAt = CACurrentMediaTime() + Self.idleRetrySeconds
    }

    // MARK: - Helpers

    private func fileKey(_ url: URL) -> String {
        let attributes = try? FileManager.default.attributesOfItem(atPath: url.path)
        let size = (attributes?[.size] as? NSNumber)?.int64Value ?? -1
        let modified = (attributes?[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0
        return "\(url.path)|\(size)|\(modified)"
    }

    private func log(_ message: String) {
        FileHandle.standardError.write(Data("wall-player: \(message)\n".utf8))
    }

    private static func makeBlackFrame(width: Int = 1920, height: Int = 1080) -> CVPixelBuffer {
        let attributes: [String: Any] = [
            kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any](),
            kCVPixelBufferMetalCompatibilityKey as String: true,
        ]
        var buffer: CVPixelBuffer?
        let status = CVPixelBufferCreate(
            kCFAllocatorDefault, width, height, kCVPixelFormatType_32BGRA, attributes as CFDictionary, &buffer
        )
        guard status == kCVReturnSuccess, let buffer else {
            fatalError("could not allocate black frame (CVReturn \(status))")
        }
        CVPixelBufferLockBaseAddress(buffer, [])
        defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
        let bytesPerRow = CVPixelBufferGetBytesPerRow(buffer)
        let base = CVPixelBufferGetBaseAddress(buffer)!
        for row in 0..<height {
            // BGRA little endian: B=0, G=0, R=0, A=255.
            let pixels = (base + row * bytesPerRow).bindMemory(to: UInt32.self, capacity: width)
            for column in 0..<width {
                pixels[column] = 0xFF00_0000
            }
        }
        return buffer
    }
}

// All mutable state is confined to `queue`; asset loading runs in a `Task` and hops back onto it.
extension PlaybackEngine: @unchecked Sendable {}
