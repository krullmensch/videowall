import Foundation

/// What the live preview of the Mac app shows.
public enum LivePreviewTarget: Equatable, Sendable {
    /// The player's current file from the media directory, at `position` seconds.
    case video(url: URL, position: Double)
    /// No video to play: the player's still image takes its place.
    case still(isStale: Bool)

    /// Smallest deviation that makes the preview jump.
    static let seekThresholdSeconds = 1.0

    public static func resolve(player: PlayerTelemetry?, mediaDirectory: URL, now: Date,
                               fileExists: (URL) -> Bool) -> LivePreviewTarget {
        guard let player else { return .still(isStale: false) }
        guard player.isFresh, let updatedAt = player.updatedAt,
              now.timeIntervalSince(updatedAt) <= RuntimeStatusMonitor.statusMaxAge else {
            return .still(isStale: true)
        }
        let name = (player.currentFile.map { ($0 as NSString).lastPathComponent }) ?? ""
        guard !player.calibrationActive, !["", ".", "..", "/"].contains(name) else { return .still(isStale: false) }
        let url = mediaDirectory.appendingPathComponent(name)
        guard fileExists(url) else { return .still(isStale: false) }
        return .video(url: url, position: player.positionSeconds + max(0, now.timeIntervalSince(updatedAt)))
    }

    /// The time to seek to, or `nil` to let the video run on. Same rules as `correctedTime` in the web admin.
    public static func correctedTime(current: Double, expected: Double, duration: Double) -> Double? {
        let target = min(max(expected, 0), duration)
        return abs(target - current) < seekThresholdSeconds ? nil : target
    }
}
