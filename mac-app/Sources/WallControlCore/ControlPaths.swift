import Foundation

/// Single source of truth for every file-system location the installer and control app touch.
public struct ControlPaths: Equatable, Sendable {
    public static let playerLabel = "de.hochschule.wall-player"
    public static let workerLabel = "de.hochschule.wall-worker"
    public static let controlLabel = "de.hochschule.wall-control"

    public var playerLabel: String { Self.playerLabel }
    public var workerLabel: String { Self.workerLabel }
    public var controlLabel: String { Self.controlLabel }

    public let homeDirectory: URL
    public let binDirectory: URL
    public let playerConfigURL: URL
    public let workerConfigDir: URL
    public let workerEnvURL: URL
    public let workerAppURL: URL
    public let mediaDirectory: URL
    public let launchAgentsDirectory: URL
    public let logsDirectory: URL
    public let installerLogURL: URL
    public let playerLogURL: URL
    public let workerLogURL: URL
    public let controlAppBundleURL: URL
    public let controlSettingsURL: URL
    public let legacyPlayerBinURL: URL
    public let legacyWorkerBinURL: URL

    public static func live(
        home: URL = FileManager.default.homeDirectoryForCurrentUser,
        binDirectory: URL? = nil,
        mediaDirectory: URL? = nil
    ) -> ControlPaths {
        let appSupport = home.appendingPathComponent("Library/Application Support", isDirectory: true)
        let workerConfigDir = appSupport.appendingPathComponent("wall-worker", isDirectory: true)
        let logs = home.appendingPathComponent("Library/Logs", isDirectory: true)
        return ControlPaths(
            homeDirectory: home,
            binDirectory: binDirectory ?? appSupport.appendingPathComponent("videowand/bin", isDirectory: true),
            playerConfigURL: appSupport.appendingPathComponent("wall-player/config.json"),
            workerConfigDir: workerConfigDir,
            workerEnvURL: workerConfigDir.appendingPathComponent("worker.env"),
            workerAppURL: workerConfigDir.appendingPathComponent("app", isDirectory: true),
            mediaDirectory: mediaDirectory ?? home.appendingPathComponent("WallMedia", isDirectory: true),
            launchAgentsDirectory: home.appendingPathComponent("Library/LaunchAgents", isDirectory: true),
            logsDirectory: logs,
            installerLogURL: logs.appendingPathComponent("wall-installer.log"),
            playerLogURL: logs.appendingPathComponent("wall-player.log"),
            workerLogURL: logs.appendingPathComponent("wall-worker.log"),
            controlAppBundleURL: home.appendingPathComponent("Applications/Videowand.app", isDirectory: true),
            controlSettingsURL: appSupport.appendingPathComponent("videowand/control-settings.json"),
            legacyPlayerBinURL: URL(fileURLWithPath: "/usr/local/bin/wall-player"),
            legacyWorkerBinURL: URL(fileURLWithPath: "/usr/local/bin/wall-worker")
        )
    }
}
