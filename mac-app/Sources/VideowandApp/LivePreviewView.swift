import AppKit
import AVFoundation
import SwiftUI
import WallControlCore

/// Three portrait monitors with the wall's bezel gaps, showing the muted video of what the wall is playing (kept in
/// step with the player's reported position) or the player's still image, with the runtime bar split across them.
/// Draws nothing when there is neither; the caller shows the placeholder.
struct LivePreviewView: NSViewRepresentable {
    let mediaDirectory: URL
    let bezelPx: Int
    let showsProgressBar: Bool
    let stillImageData: Data?
    let stillIsStale: Bool
    /// Reports `.video` (the position is not updated) or `.still`, only on changes.
    let onChange: (LivePreviewTarget) -> Void

    func makeNSView(context: Context) -> LivePreviewSurface { LivePreviewSurface() }

    func updateNSView(_ view: LivePreviewSurface, context: Context) {
        view.mediaDirectory = mediaDirectory
        view.bezelPx = bezelPx
        view.showsProgressBar = showsProgressBar
        view.stillImageData = stillImageData
        view.stillIsStale = stillIsStale
        view.onChange = onChange
    }

    static func dismantleNSView(_ view: LivePreviewSurface, coordinator: ()) { view.stop() }
}

/// One portrait screen of the preview: its slice of the video or still image, its number and its bar segment.
private final class MonitorLayer {
    let container = CALayer()
    let video = AVPlayerLayer()
    let still = CALayer()
    let badge = CALayer()
    let number = CATextLayer()
    let barTrack = CALayer()
    let barFill = CALayer()

    init(index: Int, player: AVPlayer) {
        container.masksToBounds = true
        container.backgroundColor = NSColor.black.cgColor
        container.borderColor = NSColor.white.withAlphaComponent(0.16).cgColor
        container.borderWidth = 1
        container.cornerRadius = 3
        video.player = player
        video.videoGravity = .resize
        still.contentsGravity = .resize
        still.contentsRect = CGRect(x: CGFloat(index) / 3.0, y: 0, width: 1.0 / 3.0, height: 1.0)
        badge.backgroundColor = NSColor.black.withAlphaComponent(0.65).cgColor
        badge.cornerRadius = 3
        number.string = "\(index + 1)"
        number.alignmentMode = .center
        number.foregroundColor = NSColor.white.withAlphaComponent(0.55).cgColor
        barTrack.backgroundColor = NSColor.black.withAlphaComponent(0.5).cgColor
        barFill.backgroundColor = NSColor.white.cgColor
        badge.addSublayer(number)
        [video, still, barTrack, barFill, badge].forEach(container.addSublayer)
    }
}

/// Reads the player status once a second while its window can be seen; otherwise the player is paused and nothing
/// is read. Decoding stays in AVFoundation, and the bar only moves while the video does.
final class LivePreviewSurface: NSView {
    var mediaDirectory: URL?
    var showsProgressBar = true { didSet { layoutBar() } }
    var bezelPx = RuntimeSnapshot.defaultBezelPx { didSet { if bezelPx != oldValue { needsLayout = true } } }
    var stillImageData: Data? {
        didSet {
            guard stillImageData != oldValue else { return }
            stillImage = stillImageData.flatMap { NSImage(data: $0)?.cgImage(forProposedRect: nil, context: nil, hints: nil) }
            updateContent()
        }
    }
    var stillIsStale = false { didSet { if stillIsStale != oldValue { updateContent() } } }
    var onChange: ((LivePreviewTarget) -> Void)?

    private let player = AVPlayer()
    private lazy var monitors = (0..<3).map { MonitorLayer(index: $0, player: player) }
    private var stillImage: CGImage?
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
        wantsLayer = true
        monitors.forEach { layer?.addSublayer($0.container) }
        updateContent()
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
        guard bounds.width > 0, bounds.height > 0 else { return }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        let gap = CGFloat(max(0, bezelPx))
        let wallW = 3 * 1080 + 2 * gap
        let picture = AVMakeRect(aspectRatio: CGSize(width: wallW, height: 1920), insideRect: bounds)
        let scale = picture.width / wallW
        let monW = 1080 * scale, monH = picture.height, gapW = gap * scale
        let badgeSize = max(14, min(22, monH * 0.07))
        let margin: CGFloat = 5
        let barHeight = max(3, monH * 5 / 1920)
        let contentsScale = window?.backingScaleFactor ?? 2
        for (i, monitor) in monitors.enumerated() {
            let size = CGRect(x: 0, y: 0, width: monW, height: monH)
            monitor.container.frame = size.offsetBy(dx: picture.minX + CGFloat(i) * (monW + gapW), dy: picture.minY)
            monitor.video.frame = CGRect(x: -CGFloat(i) * monW, y: 0, width: 3 * monW, height: monH)
            monitor.still.frame = size
            monitor.badge.frame = CGRect(x: margin, y: monH - badgeSize - margin, width: badgeSize, height: badgeSize)
            let fontSize = badgeSize * 0.62
            monitor.number.font = NSFont.monospacedSystemFont(ofSize: fontSize, weight: .semibold)
            monitor.number.fontSize = fontSize
            monitor.number.contentsScale = contentsScale
            monitor.number.frame = CGRect(x: 0, y: (badgeSize - fontSize * 1.25) / 2,
                                          width: badgeSize, height: fontSize * 1.25)
            monitor.barTrack.frame = CGRect(x: 0, y: 0, width: monW, height: barHeight)
        }
        CATransaction.commit()
        layoutBar()
    }

    override func viewDidChangeBackingProperties() {
        super.viewDidChangeBackingProperties()
        needsLayout = true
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

        let changed = target != reported
        reported = target
        updateContent()
        if changed { onChange?(target) }
    }

    /// Video, still image or nothing, depending on the last reported target.
    private func updateContent() {
        let showsVideo = reported.map(isVideo) ?? false
        let showsStill = !showsVideo && stillImage != nil
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for monitor in monitors {
            monitor.container.isHidden = !showsVideo && !showsStill
            monitor.video.isHidden = !showsVideo
            monitor.still.isHidden = !showsStill
            monitor.still.contents = stillImage
            monitor.still.opacity = stillIsStale ? 0.4 : 1.0
        }
        CATransaction.commit()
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

    /// One bar across the three screens, not across the bezel gaps: each monitor fills its third of the runtime.
    private func layoutBar() {
        let duration = player.currentItem?.duration.seconds ?? .nan
        let visible = showsProgressBar && (reported.map(isVideo) ?? false) && duration.isFinite && duration > 0
            && url != nil
        let progress = visible ? min(max(player.currentTime().seconds / duration, 0), 1) : 0
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        for (i, monitor) in monitors.enumerated() {
            monitor.barTrack.isHidden = !visible
            monitor.barFill.isHidden = !visible
            var fill = monitor.barTrack.frame
            fill.size.width *= min(max(progress * 3 - Double(i), 0), 1)
            monitor.barFill.frame = fill
        }
    }
}
