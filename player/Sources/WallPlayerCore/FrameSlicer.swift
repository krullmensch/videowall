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

    /// Returns three BGRA frames in monitor order, each sized 1920×1080.
    public func slice(_ source: CVPixelBuffer) throws -> [CVPixelBuffer] {
        let sourceWidth = CVPixelBufferGetWidth(source)
        let sourceHeight = CVPixelBufferGetHeight(source)
        guard sourceWidth == Int(WallGeometry.sourceSize.width), sourceHeight == Int(WallGeometry.sourceSize.height) else {
            throw FrameSlicerError.wrongSourceSize(width: sourceWidth, height: sourceHeight)
        }
        guard let pixelBufferPool else {
            throw FrameSlicerError.bufferAllocationFailed
        }

        let activeRotations = currentRotations
        let sourceImage = CIImage(cvPixelBuffer: source)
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
}
