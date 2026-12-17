import Foundation

/// One periodic JSON statistics line written to `wall-player.log` (`statsLine` in `main.swift`).
public struct PlayerStatsLine: Decodable, Equatable, Sendable {
    public let t: String?
    public let sent: Int
    public let repeated: Int
    public let skippedFiles: Int
    public let blackFrames: Int
    public let maxSliceMs: Double
    public let current: String?

    public init(t: String?, sent: Int, repeated: Int, skippedFiles: Int, blackFrames: Int,
                maxSliceMs: Double, current: String?) {
        self.t = t
        self.sent = sent
        self.repeated = repeated
        self.skippedFiles = skippedFiles
        self.blackFrames = blackFrames
        self.maxSliceMs = maxSliceMs
        self.current = current
    }

    /// `nil` for everything that is not a complete stats object (plain log text, other JSON, `{}`).
    public static func parse(_ line: String) -> PlayerStatsLine? {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        guard trimmed.hasPrefix("{"), trimmed.hasSuffix("}") else { return nil }
        return try? JSONDecoder().decode(PlayerStatsLine.self, from: Data(trimmed.utf8))
    }
}

/// Reads only the bytes appended to a log file since the previous call. It follows a byte offset plus the
/// inode, so truncation and rotation restart at offset 0, and it never returns a half-written last line.
/// Every returned line has already passed through `SecretRedactor`.
public final class LogFileTailer: @unchecked Sendable {
    public static let defaultInitialBacklogBytes = 64 * 1024
    /// Upper bound per call, so a huge backlog is consumed in bounded steps instead of one allocation.
    static let maxReadBytes = 1_048_576

    private struct FileState {
        var inode: UInt64
        var offset: UInt64
    }

    private let lock = NSLock()
    private let initialBacklogBytes: UInt64
    private var redactor: SecretRedactor
    private var states: [String: FileState] = [:]

    /// - Parameter initialBacklogBytes: how much of an already existing file the first read looks back at.
    public init(redactor: SecretRedactor = SecretRedactor(),
                initialBacklogBytes: Int = LogFileTailer.defaultInitialBacklogBytes) {
        self.redactor = redactor
        self.initialBacklogBytes = UInt64(max(0, initialBacklogBytes))
    }

    public func updateRedactor(_ redactor: SecretRedactor) {
        lock.lock(); defer { lock.unlock() }
        self.redactor = redactor
    }

    public func readNewLines(from url: URL) -> [String] {
        lock.lock(); defer { lock.unlock() }
        let key = url.path
        var info = stat()
        guard stat(key, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG else {
            states[key] = nil // a file that appears later is a new file
            return []
        }
        let inode = UInt64(info.st_ino)
        let size = UInt64(info.st_size)

        var offset: UInt64
        var skipPartialFirstLine = false
        if let state = states[key] {
            offset = (state.inode == inode && size >= state.offset) ? state.offset : 0
        } else if size > initialBacklogBytes {
            offset = size - initialBacklogBytes - 1 // one byte before the window tells where a line starts
            skipPartialFirstLine = true
        } else {
            offset = 0
        }

        guard var data = read(url, from: offset) else { return [] }
        if skipPartialFirstLine {
            guard let newline = data.firstIndex(of: 0x0A) else {
                states[key] = FileState(inode: inode, offset: offset + UInt64(data.count))
                return []
            }
            let drop = data.distance(from: data.startIndex, to: newline) + 1
            offset += UInt64(drop)
            data = data.dropFirst(drop)
        }

        let consumed: Int
        if let lastNewline = data.lastIndex(of: 0x0A) {
            consumed = data.distance(from: data.startIndex, to: lastNewline) + 1
        } else if data.count >= Self.maxReadBytes {
            consumed = data.count // an endless line must not stall the tailer
        } else {
            states[key] = FileState(inode: inode, offset: offset)
            return []
        }
        states[key] = FileState(inode: inode, offset: offset + UInt64(consumed))

        let text = String(decoding: data.prefix(consumed), as: UTF8.self)
        return text.split(separator: "\n", omittingEmptySubsequences: true).compactMap { raw in
            var line = Substring(raw)
            if line.hasSuffix("\r") { line = line.dropLast() }
            return line.isEmpty ? nil : redactor.redact(String(line))
        }
    }

    private func read(_ url: URL, from offset: UInt64) -> Data? {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return nil }
        defer { try? handle.close() }
        do {
            try handle.seek(toOffset: offset)
            return try handle.read(upToCount: Self.maxReadBytes) ?? Data()
        } catch {
            return nil
        }
    }

    /// Severity of a log line for the compact log. `nil` marks periodic noise (the JSON stats lines) that must
    /// never be shown, not even when the current clip's name contains "error".
    public static func level(for line: String) -> LogLevel? {
        if PlayerStatsLine.parse(line) != nil { return nil }
        let text = line.lowercased()
        if ["error", "fatal", "could not", "failed", "exception", "fehler", "fehlgeschlagen"]
            .contains(where: text.contains) { return .error }
        if text.contains("warn") { return .warning } // also "warning" and "warnung"
        return .raw
    }
}
