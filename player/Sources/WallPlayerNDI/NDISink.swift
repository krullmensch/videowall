import CNDI
import CoreVideo
import WallPlayerCore

public enum NDISinkError: Error, Equatable {
    case initFailed
    case senderCreateFailed(name: String)
}

/// Synchronously sends one BGRA frame per NDI output, sharing the supplied 100-ns timecode.
public final class NDISink: FrameSink {
    // NDI library startup is process-wide and must happen once before creating senders.
    private static let initialized = NDIlib_initialize()
    private var senders: [NDIlib_send_instance_t] = []

    public var isNDIActive: Bool { !senders.isEmpty }
    public var kind: SinkKind { .ndi }

    public init(names: [String]) throws {
        guard names.count == 3, Self.initialized else { throw NDISinkError.initFailed }

        for name in names {
            let sender = name.withCString { namePointer -> NDIlib_send_instance_t? in
                var settings = NDIlib_send_create_t()
                settings.p_ndi_name = namePointer
                settings.clock_video = false
                settings.clock_audio = false
                return NDIlib_send_create(&settings)
            }
            guard let sender else {
                senders.forEach { NDIlib_send_destroy($0) }
                senders.removeAll()
                throw NDISinkError.senderCreateFailed(name: name)
            }
            senders.append(sender)
        }
    }

    deinit {
        senders.forEach { NDIlib_send_destroy($0) }
    }

    public func send(frames: [CVPixelBuffer], timecode: Int64, fps: Int) {
        guard frames.count == 3, fps > 0, fps <= Int(Int32.max) else { return }

        for (sender, buffer) in zip(senders, frames) {
            let width = CVPixelBufferGetWidth(buffer)
            let height = CVPixelBufferGetHeight(buffer)
            let stride = CVPixelBufferGetBytesPerRow(buffer)
            guard CVPixelBufferGetPixelFormatType(buffer) == kCVPixelFormatType_32BGRA,
                  width > 0, width <= Int(Int32.max),
                  height > 0, height <= Int(Int32.max),
                  stride > 0, stride <= Int(Int32.max),
                  CVPixelBufferLockBaseAddress(buffer, .readOnly) == kCVReturnSuccess else { continue }
            defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
            guard let baseAddress = CVPixelBufferGetBaseAddress(buffer) else { continue }

            var frame = NDIlib_video_frame_v2_t()
            frame.xres = Int32(width)
            frame.yres = Int32(height)
            frame.FourCC = NDIlib_FourCC_video_type_BGRA
            frame.frame_rate_N = Int32(fps)
            frame.frame_rate_D = 1
            frame.picture_aspect_ratio = 16.0 / 9.0
            frame.frame_format_type = NDIlib_frame_format_type_progressive
            frame.timecode = timecode
            frame.p_data = baseAddress.assumingMemoryBound(to: UInt8.self)
            frame.line_stride_in_bytes = Int32(stride)
            NDIlib_send_send_video_v2(sender, &frame)
        }
    }
}
