import CoreImage
import CoreVideo
import Foundation

/// Geometry of the simulation picture: the three monitors upright, side by side, with a small gap.
/// CoreImage coordinates (origin bottom-left).
public enum SimulationLayout {
    public static let gap: CGFloat = 40
    public static let canvasSize = CGSize(
        width: CGFloat(WallGeometry.monitorCount) * WallGeometry.monitorWidth
            + CGFloat(WallGeometry.monitorCount - 1) * gap,
        height: WallGeometry.monitorHeight
    )

    /// Maps the 1920×1080 output of `monitor` back to its upright portrait place on the canvas.
    public static func transform(for rotation: Rotation, monitor: Int) -> CGAffineTransform {
        WallGeometry.transform(for: rotation, monitor: 0).inverted()
            .concatenating(CGAffineTransform(translationX: CGFloat(monitor) * (WallGeometry.monitorWidth + gap), y: 0))
    }
}

/// Stands in for NDI on a developer Mac: composes exactly the buffers it is handed into one picture.
///
/// `send` never blocks. While a picture is being composed only the newest triple is kept and older ones
/// are dropped. The buffers stay retained until they are copied into the image, so their pool cannot
/// hand them out again in the meantime.
public final class SimulationSink: FrameSink {
    /// Size of the picture relative to the canvas.
    public static let scale: CGFloat = 0.5

    public var isNDIActive: Bool { true }
    public var kind: SinkKind { .simulation }

    private let rotations: () -> [Rotation]
    private let present: (CGImage) -> Void
    private let queue = DispatchQueue(label: "wall-player.simulation", qos: .userInitiated)
    private let lock = NSLock()
    private var pending: [CVPixelBuffer]?
    private var composing = false
    // Pixel values pass through unchanged, as they do in `FrameSlicer`.
    private let context = CIContext(options: [.cacheIntermediates: false, .workingColorSpace: NSNull()])

    /// `present` receives each finished picture on the sink's own queue.
    public init(rotations: @escaping () -> [Rotation], present: @escaping (CGImage) -> Void) {
        self.rotations = rotations
        self.present = present
    }

    public func send(frames: [CVPixelBuffer], timecode: Int64, fps: Int) {
        guard frames.count == WallGeometry.monitorCount else { return }
        lock.lock()
        pending = frames
        let start = !composing
        composing = true
        lock.unlock()
        if start { queue.async { self.drain() } }
    }

    /// Blocks until all handed-over frames are presented or dropped. For tests.
    func waitUntilIdle() {
        queue.sync {}
    }

    private func drain() {
        while true {
            lock.lock()
            let frames = pending
            pending = nil
            composing = frames != nil
            lock.unlock()
            guard let frames else { return }
            autoreleasepool {
                if let image = compose(frames) { present(image) }
            }
        }
    }

    private func compose(_ frames: [CVPixelBuffer]) -> CGImage? {
        let activeRotations = rotations()
        let shrink = CGAffineTransform(scaleX: Self.scale, y: Self.scale)
        let bounds = CGRect(origin: .zero, size: SimulationLayout.canvasSize).applying(shrink).integral
        var picture = CIImage(color: CIColor(red: 0.2, green: 0.2, blue: 0.2)).cropped(to: bounds)
        for (monitor, buffer) in frames.enumerated() {
            let transform = SimulationLayout.transform(for: activeRotations[monitor], monitor: monitor)
                .concatenating(shrink)
            picture = CIImage(cvPixelBuffer: buffer).transformed(by: transform).composited(over: picture)
        }
        // `deferred: false` renders now, while the buffers are still retained.
        return context.createCGImage(picture, from: bounds, format: .RGBA8,
                                     colorSpace: CGColorSpace(name: CGColorSpace.sRGB), deferred: false)
    }
}
