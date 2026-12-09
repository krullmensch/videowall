import CoreVideo

/// Sends one synchronized group of output frames, with timecode in NDI 100-ns units.
public protocol FrameSink: AnyObject {
    var isNDIActive: Bool { get }
    func send(frames: [CVPixelBuffer], timecode: Int64, fps: Int)
}

public extension FrameSink {
    var isNDIActive: Bool { false }
}

/// Discards frames when NDI is unavailable or a sender is not required.
public final class NullSink: FrameSink {
    public private(set) var sentCount = 0

    public init() {}

    public func send(frames: [CVPixelBuffer], timecode: Int64, fps: Int) {
        sentCount += 1
    }
}
