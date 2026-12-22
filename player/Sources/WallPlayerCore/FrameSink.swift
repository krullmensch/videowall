import CoreVideo

/// Which output a sink really is; written to `.player-status.json` as `sinkKind`.
public enum SinkKind: String, Sendable {
    case ndi, null, simulation

    /// Simulation wins even in an NDI build, so a simulating Mac never sends real NDI.
    public static func select(simulation: Bool, ndiAvailable: Bool) -> SinkKind {
        if simulation { return .simulation }
        return ndiAvailable ? .ndi : .null
    }
}

/// Sends one synchronized group of output frames, with timecode in NDI 100-ns units.
public protocol FrameSink: AnyObject {
    var isNDIActive: Bool { get }
    var kind: SinkKind { get }
    func send(frames: [CVPixelBuffer], timecode: Int64, fps: Int)
}

public extension FrameSink {
    var isNDIActive: Bool { false }
    var kind: SinkKind { .null }
}

/// Discards frames when NDI is unavailable or a sender is not required.
public final class NullSink: FrameSink {
    public private(set) var sentCount = 0

    public init() {}

    public func send(frames: [CVPixelBuffer], timecode: Int64, fps: Int) {
        sentCount += 1
    }
}
