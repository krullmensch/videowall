import Foundation

public enum MonitorRotation: String, Codable, CaseIterable, Sendable { case cw, ccw }

public enum WorkerEncoder: String, Codable, CaseIterable, Sendable {
    case videotoolbox = "h264_videotoolbox"
    case libx264
}

public enum ConfigStoreError: Error, Equatable, Sendable {
    case invalidPlayerConfig(String)
    case writeFailed(path: String, reason: String)
}

/// The values of `worker.env` the control app edits. Every other `KEY=VALUE` pair lives in `extraEntries`.
public struct WorkerEnvConfig: Equatable, Sendable {
    static let placeholderServerURL = "https://wall.example.org"
    static let placeholderTokenPrefix = "change-me"

    public var serverUrl: String
    public var deviceToken: String
    public var mediaDir: String
    public var encoder: WorkerEncoder
    public var extraEntries: [String: String]

    public init(serverUrl: String, deviceToken: String, mediaDir: String,
                encoder: WorkerEncoder = .videotoolbox, extraEntries: [String: String] = [:]) {
        self.serverUrl = serverUrl
        self.deviceToken = deviceToken
        self.mediaDir = mediaDir
        self.encoder = encoder
        self.extraEntries = extraEntries
    }

    /// `false` while URL or token is empty or still the template placeholder (same rule as `install-worker.sh`).
    public var isConfiguredForLaunch: Bool {
        let url = serverUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        let token = deviceToken.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !url.isEmpty, !token.isEmpty else { return false }
        var normalizedURL = url.lowercased()
        while normalizedURL.hasSuffix("/") { normalizedURL.removeLast() }
        if normalizedURL == Self.placeholderServerURL { return false }
        return !token.lowercased().hasPrefix(Self.placeholderTokenPrefix)
    }
}

/// Mirrors `PlayerConfig` (`player/Sources/WallPlayerCore/PlayerConfig.swift`) key for key, including its
/// defaults and validation, so a file written here is always loadable by `wall-player`.
public struct PlayerConfigDocument: Codable, Equatable, Sendable {
    public static let senderCount = 3
    public static let defaultSenderNames = ["WALL-1", "WALL-2", "WALL-3"]

    public var mediaDir: String
    public var fallbackFile: String?
    public var fallbackImage: String?
    public var senderNames: [String]
    public var rotations: [MonitorRotation]
    public var fps: Int
    public var statsIntervalSeconds: Int
    /// Only kept so that rewriting the file does not drop it; `nil` = key absent.
    public var simulation: Bool?

    public static var defaultValue: PlayerConfigDocument {
        PlayerConfigDocument(mediaDir: FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("WallMedia", isDirectory: true).path)
    }

    public init(mediaDir: String, fallbackFile: String? = nil, fallbackImage: String? = nil,
                senderNames: [String] = PlayerConfigDocument.defaultSenderNames,
                rotations: [MonitorRotation] = [.cw, .cw, .cw],
                fps: Int = 30, statsIntervalSeconds: Int = 10, simulation: Bool? = nil) {
        self.mediaDir = mediaDir
        self.fallbackFile = fallbackFile
        self.fallbackImage = fallbackImage
        self.senderNames = senderNames
        self.rotations = rotations
        self.fps = fps
        self.statsIntervalSeconds = statsIntervalSeconds
        self.simulation = simulation
    }

    private enum CodingKeys: String, CodingKey {
        case mediaDir, fallbackFile, fallbackImage, senderNames, rotations, fps, statsIntervalSeconds, simulation
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        mediaDir = try c.decode(String.self, forKey: .mediaDir)
        fallbackFile = try c.decodeIfPresent(String.self, forKey: .fallbackFile)
        fallbackImage = try c.decodeIfPresent(String.self, forKey: .fallbackImage)
        senderNames = try c.decodeIfPresent([String].self, forKey: .senderNames) ?? Self.defaultSenderNames
        rotations = try c.decodeIfPresent([MonitorRotation].self, forKey: .rotations) ?? [.cw, .cw, .cw]
        fps = try c.decodeIfPresent(Int.self, forKey: .fps) ?? 30
        statsIntervalSeconds = try c.decodeIfPresent(Int.self, forKey: .statsIntervalSeconds) ?? 10
        simulation = try c.decodeIfPresent(Bool.self, forKey: .simulation)
    }

    /// Same constraints `PlayerConfig` enforces on load.
    func validate() throws {
        guard senderNames.count == Self.senderCount else {
            throw ConfigStoreError.invalidPlayerConfig("senderNames must contain exactly 3 entries")
        }
        guard rotations.count == Self.senderCount else {
            throw ConfigStoreError.invalidPlayerConfig("rotations must contain exactly 3 entries")
        }
        guard (1...60).contains(fps) else {
            throw ConfigStoreError.invalidPlayerConfig("fps must be in 1...60")
        }
    }
}

public struct ControlSettings: Codable, Equatable, Sendable {
    public var repoPath: String?
    public var closeWindowMovesToMenuBar: Bool
    public var launchAtLoginInMenuBar: Bool

    public init(repoPath: String? = nil, closeWindowMovesToMenuBar: Bool = true, launchAtLoginInMenuBar: Bool = false) {
        self.repoPath = repoPath
        self.closeWindowMovesToMenuBar = closeWindowMovesToMenuBar
        self.launchAtLoginInMenuBar = launchAtLoginInMenuBar
    }

    private enum CodingKeys: String, CodingKey { case repoPath, closeWindowMovesToMenuBar, launchAtLoginInMenuBar }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        repoPath = try c.decodeIfPresent(String.self, forKey: .repoPath)
        closeWindowMovesToMenuBar = try c.decodeIfPresent(Bool.self, forKey: .closeWindowMovesToMenuBar) ?? true
        launchAtLoginInMenuBar = try c.decodeIfPresent(Bool.self, forKey: .launchAtLoginInMenuBar) ?? false
    }
}

/// Reads and writes the three config files the control app owns. Every write goes through a sibling
/// `.tmp` file followed by `rename(2)`, so readers never observe a half-written file.
public final class ConfigStore: Sendable {
    static let keyServerURL = "WALL_SERVER_URL"
    static let keyDeviceToken = "WALL_DEVICE_TOKEN"
    static let keyMediaDir = "WALL_MEDIA_DIR"
    static let keyEncoder = "WALL_ENCODER"
    private static let managedKeys: Set<String> = [keyServerURL, keyDeviceToken, keyMediaDir, keyEncoder]

    private let paths: ControlPaths

    public init(paths: ControlPaths) {
        self.paths = paths
    }

    // MARK: worker.env

    public func loadWorkerEnv() throws -> WorkerEnvConfig {
        var config = WorkerEnvConfig(serverUrl: "", deviceToken: "", mediaDir: paths.mediaDirectory.path)
        guard FileManager.default.fileExists(atPath: paths.workerEnvURL.path) else { return config }
        let text = try String(contentsOf: paths.workerEnvURL, encoding: .utf8)
        for line in text.components(separatedBy: "\n") {
            guard let (key, value) = Self.parseAssignment(line) else { continue }
            switch key {
            case Self.keyServerURL: config.serverUrl = value
            case Self.keyDeviceToken: config.deviceToken = value
            case Self.keyMediaDir: config.mediaDir = value
            case Self.keyEncoder: config.encoder = WorkerEncoder(rawValue: value) ?? .videotoolbox
            default: config.extraEntries[key] = value
            }
        }
        return config
    }

    /// Updates the managed keys in place, appends keys that are not in the file yet and leaves every other
    /// line (comments, blank lines, unknown keys) byte-for-byte as it was. The result is always mode 0600.
    public func saveWorkerEnv(_ config: WorkerEnvConfig) throws {
        var desired: [String: String] = config.extraEntries.filter { !Self.managedKeys.contains($0.key) }
        desired[Self.keyServerURL] = config.serverUrl
        desired[Self.keyDeviceToken] = config.deviceToken
        desired[Self.keyMediaDir] = config.mediaDir
        desired[Self.keyEncoder] = config.encoder.rawValue

        var lines: [String] = []
        if FileManager.default.fileExists(atPath: paths.workerEnvURL.path) {
            lines = try String(contentsOf: paths.workerEnvURL, encoding: .utf8).components(separatedBy: "\n")
        }
        // "a\nb\n" splits into ["a", "b", ""]; drop the artifact so appended keys do not follow a blank line.
        let hadTrailingNewline = lines.last == ""
        if hadTrailingNewline { lines.removeLast() }

        var written: Set<String> = []
        for index in lines.indices {
            guard let (key, currentValue) = Self.parseAssignment(lines[index]), let wanted = desired[key] else { continue }
            written.insert(key)
            // Keep the original spelling (quotes, `export`) when the value did not change.
            if currentValue != wanted { lines[index] = "\(key)=\(Self.formatValue(wanted))" }
        }
        for key in desired.keys.sorted() where !written.contains(key) {
            lines.append("\(key)=\(Self.formatValue(desired[key] ?? ""))")
        }
        let content = lines.joined(separator: "\n") + "\n"
        try atomicWrite(Data(content.utf8), to: paths.workerEnvURL, permissions: 0o600)
    }

    // MARK: player config

    public func loadPlayerConfig() throws -> PlayerConfigDocument {
        guard FileManager.default.fileExists(atPath: paths.playerConfigURL.path) else {
            return PlayerConfigDocument(mediaDir: paths.mediaDirectory.path)
        }
        let doc = try JSONDecoder().decode(PlayerConfigDocument.self, from: Data(contentsOf: paths.playerConfigURL))
        try doc.validate()
        return doc
    }

    public func savePlayerConfig(_ config: PlayerConfigDocument) throws {
        try config.validate()
        try atomicWrite(try Self.encode(config), to: paths.playerConfigURL, permissions: 0o644)
    }

    // MARK: control settings

    public func loadControlSettings() throws -> ControlSettings {
        guard FileManager.default.fileExists(atPath: paths.controlSettingsURL.path) else { return ControlSettings() }
        return try JSONDecoder().decode(ControlSettings.self, from: Data(contentsOf: paths.controlSettingsURL))
    }

    public func saveControlSettings(_ settings: ControlSettings) throws {
        try atomicWrite(try Self.encode(settings), to: paths.controlSettingsURL, permissions: 0o644)
    }

    // MARK: helpers

    private static func encode<T: Encodable>(_ value: T) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(value) + Data("\n".utf8)
    }

    /// Writes `<url>.tmp` with the final permissions already applied, then renames it over `url`.
    private func atomicWrite(_ data: Data, to url: URL, permissions: mode_t) throws {
        let fm = FileManager.default
        let tmp = URL(fileURLWithPath: url.path + ".tmp")
        do {
            try fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? fm.removeItem(at: tmp)
            // open(2) with the final mode: the secret is never readable by others, not even briefly.
            let fd = open(tmp.path, O_WRONLY | O_CREAT | O_EXCL, permissions)
            guard fd >= 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
            let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
            try handle.write(contentsOf: data)
            try handle.synchronize()
            try handle.close()
            // The umask can only remove bits; set the exact mode regardless.
            guard chmod(tmp.path, permissions) == 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
            guard rename(tmp.path, url.path) == 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        } catch {
            try? fm.removeItem(at: tmp)
            throw ConfigStoreError.writeFailed(path: url.path, reason: error.localizedDescription)
        }
    }

    /// Parses `KEY=VALUE` / `export KEY=VALUE` (value optionally quoted). Comments and other lines yield `nil`.
    static func parseAssignment(_ line: String) -> (String, String)? {
        var text = Substring(line.drop(while: { $0 == " " || $0 == "\t" }))
        guard !text.hasPrefix("#") else { return nil }
        if text.hasPrefix("export ") {
            text = text.dropFirst("export ".count).drop(while: { $0 == " " || $0 == "\t" })
        }
        guard let eq = text.firstIndex(of: "=") else { return nil }
        let key = String(text[text.startIndex..<eq])
        guard let first = key.unicodeScalars.first, key.unicodeScalars.allSatisfy({
            $0 == "_" || ("A"..."Z").contains($0) || ("a"..."z").contains($0) || ("0"..."9").contains($0)
        }), !("0"..."9").contains(first) else { return nil }
        return (key, parseValue(String(text[text.index(after: eq)...])))
    }

    /// Minimal POSIX-shell word parsing for one value: bare text, `'single'`, `"double"` and `\x` escapes,
    /// concatenated; an unquoted ` #` starts a comment. Enough to read what `formatValue` and hand edits produce.
    private static func parseValue(_ raw: String) -> String {
        enum Mode { case bare, single, double }
        var mode = Mode.bare
        var result = ""
        var escaped = false
        var previous: Character = " "
        for ch in raw {
            defer { previous = ch }
            switch mode {
            case .single:
                if ch == "'" { mode = .bare } else { result.append(ch) }
            case .double:
                if escaped {
                    if !"\"$`".contains(ch) { result.append("\\") }
                    result.append(ch)
                    escaped = false
                } else if ch == "\\" { escaped = true } else if ch == "\"" { mode = .bare } else { result.append(ch) }
            case .bare:
                if escaped { result.append(ch); escaped = false } else if ch == "\\" { escaped = true }
                else if ch == "'" { mode = .single } else if ch == "\"" { mode = .double }
                else if ch == "#", previous == " " || previous == "\t" { return result.trimmingCharacters(in: .whitespaces) }
                else { result.append(ch) }
            }
        }
        return mode == .bare ? result.trimmingCharacters(in: CharacterSet(charactersIn: " \t\r")) : result
    }

    /// Plain values stay unquoted (so tokens with `+/=` look the way the installer wrote them); anything
    /// the shell would split or expand is single-quoted so `. worker.env` still yields the exact value.
    private static func formatValue(_ value: String) -> String {
        let safe = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_@%+=:,./~-")
        if value.unicodeScalars.allSatisfy({ safe.contains($0) }) { return value }
        return "'" + value.replacingOccurrences(of: "'", with: "'\\''") + "'"
    }
}
