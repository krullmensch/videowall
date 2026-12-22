import CoreImage
import CoreVideo
import Foundation
import Metal

/// Failures raised while validating or rendering a three-monitor frame.
public enum FrameSlicerError: Error, Equatable {
    case wrongSourceSize(width: Int, height: Int)
    case bufferAllocationFailed
}

/// Crops a wall frame into three portrait slices and rotates them for landscape outputs.
public final class FrameSlicer {
    private let rotationsLock = NSLock()
    private var rotations: [Rotation]
    private let context: CIContext
    private let pixelBufferPool: CVPixelBufferPool?

    public var currentRotations: [Rotation] {
        rotationsLock.lock()
        defer { rotationsLock.unlock() }
        return rotations
    }

    public func setRotations(_ rotations: [Rotation]) {
        precondition(rotations.count == WallGeometry.monitorCount, "Exactly three monitor rotations are required")
        rotationsLock.lock()
        self.rotations = rotations
        rotationsLock.unlock()
    }

    /// Creates a slicer with one rotation direction for each monitor, in wall order.
    public init(rotations: [Rotation]) {
        precondition(rotations.count == WallGeometry.monitorCount, "Exactly three monitor rotations are required")
        self.rotations = rotations

        let device = MTLCreateSystemDefaultDevice()!
        context = CIContext(
            mtlDevice: device,
            options: [
                .cacheIntermediates: false,
                .workingColorSpace: NSNull(),
                .outputColorSpace: NSNull()
            ]
        )

        let attributes: [String: Any] = [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey as String: Int(WallGeometry.outputSize.width),
            kCVPixelBufferHeightKey as String: Int(WallGeometry.outputSize.height),
            kCVPixelBufferIOSurfacePropertiesKey as String: [:],
            kCVPixelBufferMetalCompatibilityKey as String: true
        ]
        var pool: CVPixelBufferPool?
        guard CVPixelBufferPoolCreate(kCFAllocatorDefault, nil, attributes as CFDictionary, &pool) == kCVReturnSuccess else {
            pixelBufferPool = nil
            return
        }
        pixelBufferPool = pool
    }

    /// Height of the runtime progress bar along the physical bottom edge of the wall, in source pixels.
    static let progressBarHeight: CGFloat = 5

    /// Returns three BGRA frames in monitor order, each sized 1920×1080.
    ///
    /// A `progress` in 0...1 draws a runtime bar along the physical bottom edge of the whole wall
    /// (dimmed track plus white fill). Values outside the range are clamped; `nil` and NaN draw nothing.
    /// The source buffer is never modified.
    public func slice(_ source: CVPixelBuffer, progress: Double? = nil) throws -> [CVPixelBuffer] {
        let sourceWidth = CVPixelBufferGetWidth(source)
        let sourceHeight = CVPixelBufferGetHeight(source)
        guard sourceWidth == Int(WallGeometry.sourceSize.width), sourceHeight == Int(WallGeometry.sourceSize.height) else {
            throw FrameSlicerError.wrongSourceSize(width: sourceWidth, height: sourceHeight)
        }
        guard let pixelBufferPool else {
            throw FrameSlicerError.bufferAllocationFailed
        }

        let activeRotations = currentRotations
        var sourceImage = CIImage(cvPixelBuffer: source)
        if let progress, !progress.isNaN {
            sourceImage = Self.drawProgressBar(on: sourceImage, progress: min(max(progress, 0), 1))
        }
        var outputs: [CVPixelBuffer] = []
        outputs.reserveCapacity(WallGeometry.monitorCount)
        let outputBounds = CGRect(origin: .zero, size: WallGeometry.outputSize)

        for monitor in 0..<WallGeometry.monitorCount {
            var outputBuffer: CVPixelBuffer?
            guard CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, pixelBufferPool, &outputBuffer) == kCVReturnSuccess,
                  let outputBuffer else {
                throw FrameSlicerError.bufferAllocationFailed
            }

            let cropped = sourceImage.cropped(to: WallGeometry.cropRect(monitor: monitor))
            let transformed = cropped.transformed(by: WallGeometry.transform(for: activeRotations[monitor], monitor: monitor))
            context.render(transformed, to: outputBuffer, bounds: outputBounds, colorSpace: nil)
            outputs.append(outputBuffer)
        }

        return outputs
    }

    /// Draws the bar in wall coordinates (origin bottom-left), before cropping and rotating.
    private static func drawProgressBar(on image: CIImage, progress: Double) -> CIImage {
        let wallWidth = WallGeometry.sourceSize.width
        let trackRect = CGRect(x: 0, y: 0, width: wallWidth, height: progressBarHeight)
        var result = CIImage(color: CIColor(red: 0, green: 0, blue: 0, alpha: 0.5))
            .cropped(to: trackRect)
            .composited(over: image)
        let fillWidth = (wallWidth * CGFloat(progress)).rounded()
        if fillWidth > 0 {
            let fillRect = CGRect(x: 0, y: 0, width: fillWidth, height: progressBarHeight)
            result = CIImage(color: CIColor(red: 1, green: 1, blue: 1, alpha: 1))
                .cropped(to: fillRect)
                .composited(over: result)
        }
        return result
    }
}
