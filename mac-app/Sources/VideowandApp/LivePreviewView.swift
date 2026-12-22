import AppKit
import AVFoundation
import SwiftUI
import WallControlCore

/// Muted video of what the wall is playing, kept in step with the player's reported position, with the runtime
/// bar as its own layer. Draws nothing and reports `.still` when there is no video; the caller shows the still image.
struct LivePreviewView: NSViewRepresentable {
    let mediaDirectory: URL
    let showsProgressBar: Bool
    /// Reports `.video` (the position is not updated) or `.still`, only on changes.
    let onChange: (LivePreviewTarget) -> Void

    func makeNSView(context: Context) -> LivePreviewSurface { LivePreviewSurface() }

    func updateNSView(_ view: LivePreviewSurface, context: Context) {
        view.mediaDirectory = mediaDirectory
        view.showsProgressBar = showsProgressBar
        view.onChange = onChange
    }

    static func dismantleNSView(_ view: LivePreviewSurface, coordinator: ()) { view.stop() }
}

/// Reads the player status once a second while its window can be seen; otherwise the player is paused and nothing
/// is read. Decoding stays in AVFoundation, and the bar only moves while the video does.
final class LivePreviewSurface: NSView {
    var mediaDirectory: URL?
    var showsProgressBar = true { didSet { layoutBar() } }
    var onChange: ((LivePreviewTarget) -> Void)?

    private let player = AVPlayer()
    private let videoLayer = AVPlayerLayer()
    private let barTrack = CALayer()
    private let barFill = CALayer()
    private var url: URL?
    private var loader = LivePreviewLoader()
    private var reported: LivePreviewTarget?
    private var statusTimer: Timer?
    private var timeObserver: Any?
    private var itemStatus: NSKeyValueObservation?
    private var windowObservers: [NSObjectProtocol] = []

    override init(frame: NSRect) {
        super.init(frame: frame)
        player.isMuted = true
        player.preventsDisplaySleepDuringVideoPlayback = false
        videoLayer.player = player
        videoLayer.videoGravity = .resizeAspect
        barTrack.backgroundColor = NSColor.black.withAlphaComponent(0.5).cgColor
        barFill.backgroundColor = NSColor.white.cgColor
        wantsLayer = true
        layer?.addSublayer(videoLayer)
        layer?.addSublayer(barTrack)
        layer?.addSublayer(barFill)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        stop()
        guard let window else { return }
        let names: [NSNotification.Name] = [NSWindow.didChangeOcclusionStateNotification,
                                            NSWindow.didMiniaturizeNotification,
                                            NSWindow.didDeminiaturizeNotification]
        windowObservers = names.map { name in
            NotificationCenter.default.addObserver(forName: name, object: window, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.tick() }
            }
        }
        let timer = Timer(timeInterval: 1, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.tick() }
        }
        RunLoop.main.add(timer, forMode: .common)
        statusTimer = timer
        timeObserver = player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 30), queue: .main) {
            [weak self] _ in
            MainActor.assumeIsolated { self?.layoutBar() }
        }
        DispatchQueue.main.async { [weak self] in self?.tick() } // not inside the SwiftUI view update
    }

    func stop() {
        statusTimer?.invalidate()
        statusTimer = nil
        windowObservers.forEach(NotificationCenter.default.removeObserver)
        windowObservers = []
        if let timeObserver { player.removeTimeObserver(timeObserver) }
        timeObserver = nil
        player.pause()
    }

    override func layout() {
        super.layout()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        videoLayer.frame = bounds
        CATransaction.commit()
        layoutBar()
    }

    /// Also covers the menu bar mode: an ordered-out window is not visible even while the popover is open.
    private var isOnScreen: Bool {
        guard let window else { return false }
        return window.isVisible && !window.isMiniaturized && window.occlusionState.contains(.visible)
    }

    private func tick() {
        guard statusTimer != nil, let mediaDirectory else { return }
        guard isOnScreen else {
            player.pause()
            return
        }
        let now = Date()
        var target = LivePreviewTarget.resolve(
            player: RuntimeStatusMonitor.readPlayerTelemetry(mediaDirectory: mediaDirectory, now: now),
            mediaDirectory: mediaDirectory, now: now,
            fileExists: { FileManager.default.fileExists(atPath: $0.path) })

        if case let .video(newURL, position) = target {
            let step = loader.step(url: newURL, state: itemState, now: now)
            if step.load { load(newURL) }
            if step.showsStill {
                target = .still(isStale: false)
            } else {
                sync(to: position)
                target = .video(url: newURL, position: 0)
            }
        } else {
            player.pause()
        }

        videoLayer.isHidden = !isVideo(target)
        if target != reported {
            reported = target
            onChange?(target)
        }
        layoutBar()
    }

    private var itemState: LivePreviewLoader.State {
        switch player.currentItem?.status {
        case .readyToPlay: .ready
        case .failed: .failed
        default: .loading
        }
    }

    private func isVideo(_ target: LivePreviewTarget) -> Bool {
        if case .video = target { return true }
        return false
    }

    private func load(_ newURL: URL) {
        url = newURL
        let item = AVPlayerItem(url: newURL)
        // Sync as soon as the duration is known, not only on the next tick.
        itemStatus = item.observe(\.status) { [weak self] _, _ in
            DispatchQueue.main.async { self?.tick() }
        }
        player.replaceCurrentItem(with: item)
    }

    /// The last frame stays at the end until the status reports an earlier position (the next run of a loop).
    private func sync(to expected: Double) {
        guard let item = player.currentItem, item.status == .readyToPlay else { return }
        let duration = item.duration.seconds
        guard duration.isFinite, duration > 0 else { return }
        var time = player.currentTime().seconds
        if let target = LivePreviewTarget.correctedTime(current: time, expected: expected, duration: duration) {
            player.seek(to: CMTime(seconds: target, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
            time = target
        }
        if player.rate == 0 && time < duration { player.play() }
    }

    /// Along the bottom edge of the picture, to scale with the wall's 5 px but at least 3 pt.
    private func layoutBar() {
        let item = player.currentItem
        let duration = item?.duration.seconds ?? .nan
        let size = item?.presentationSize ?? .zero
        let visible = showsProgressBar && !videoLayer.isHidden && duration.isFinite && duration > 0
            && size.width > 0 && size.height > 0 && url != nil
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        barTrack.isHidden = !visible
        barFill.isHidden = !visible
        guard visible else { return }
        let picture = AVMakeRect(aspectRatio: size, insideRect: bounds)
        let height = max(3, picture.height * 5 / 1920)
        let progress = min(max(player.currentTime().seconds / duration, 0), 1)
        barTrack.frame = CGRect(x: picture.minX, y: picture.minY, width: picture.width, height: height)
        barFill.frame = CGRect(x: picture.minX, y: picture.minY, width: picture.width * progress, height: height)
    }
}
