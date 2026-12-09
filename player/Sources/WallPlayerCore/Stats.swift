/// Frame statistics of a running `PlaybackEngine`. Counters are cumulative since `start()`.
public struct Stats: Equatable {
    /// Every frame triple handed to the sink (new, repeated and black frames).
    public var sent: Int = 0
    /// Ticks without a new source frame, so the previous triple was sent again.
    public var repeated: Int = 0
    /// Playlist entries that could not be played (unreadable, no video, wrong size, playback failure).
    public var skippedFiles: Int = 0
    /// Ticks for which black frames were sent because nothing was playing.
    public var blackFrames: Int = 0
    /// Slowest `FrameSlicer.slice` call so far, in milliseconds.
    public var maxSliceMillis: Double = 0
    /// Slowest slice since the previous `PlaybackEngine.reportStats()` call, in milliseconds.
    public var intervalMaxSliceMillis: Double = 0
    /// File name of the item on screen, nil while black frames are sent.
    public var currentFile: String?
    /// Playback position of the current item in seconds, 0 when not playing a video.
    public var positionSeconds: Double = 0
    /// Whether NDI senders are active.
    public var ndiActive: Bool = false
    /// Whether the calibration test pattern is currently displayed.
    public var calibrationActive: Bool = false

    public init() {}
}
