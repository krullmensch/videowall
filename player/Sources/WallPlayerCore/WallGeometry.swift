import CoreGraphics

/// Direction in which a portrait monitor slice is rotated into the landscape NDI frame.
public enum Rotation: String, Codable, Sendable {
    /// Clockwise: the top of the portrait slice ends up on the right edge of the output.
    case cw
    /// Counter-clockwise: the top of the portrait slice ends up on the left edge of the output.
    case ccw
}

/// Geometry of the three-monitor wall. All coordinates use CoreImage conventions
/// (origin bottom-left, y pointing up).
public enum WallGeometry {
    public static let monitorCount = 3
    public static let monitorWidth: CGFloat = 1080
    public static let monitorHeight: CGFloat = 1920
    /// Rendered wall file: three portrait monitors side by side, bezels already removed.
    public static let sourceSize = CGSize(width: 3240, height: 1920)
    /// Landscape frame each BirdDog receives via NDI.
    public static let outputSize = CGSize(width: 1920, height: 1080)

    /// Region of the source frame shown on `monitor` (0...2).
    public static func cropRect(monitor: Int) -> CGRect {
        precondition((0..<monitorCount).contains(monitor), "monitor must be 0...2")
        return CGRect(x: CGFloat(monitor) * monitorWidth, y: 0, width: monitorWidth, height: monitorHeight)
    }

    /// Maps `cropRect(monitor:)` onto `(0, 0, 1920, 1080)`, rotated by 90° in the given direction.
    public static func transform(for rotation: Rotation, monitor: Int) -> CGAffineTransform {
        let toOrigin = CGAffineTransform(translationX: -cropRect(monitor: monitor).minX, y: 0)
        let rotate: CGAffineTransform
        switch rotation {
        case .cw:
            // (x, y) -> (y, 1080 - x): top edge goes right, left edge goes up.
            rotate = CGAffineTransform(a: 0, b: -1, c: 1, d: 0, tx: 0, ty: outputSize.height)
        case .ccw:
            // (x, y) -> (1920 - y, x): top edge goes left, left edge goes down.
            rotate = CGAffineTransform(a: 0, b: 1, c: -1, d: 0, tx: outputSize.width, ty: 0)
        }
        return toOrigin.concatenating(rotate)
    }
}
