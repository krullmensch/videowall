import Foundation

public enum LogSource: String, Codable, CaseIterable, Sendable {
    case installer, player, worker, system
}

public enum LogLevel: String, Codable, Sendable {
    case info, warning, error, raw
}

public struct LogEntry: Identifiable, Equatable, Sendable {
    public let id: UUID
    public let timestamp: Date
    public let source: LogSource
    public let level: LogLevel
    public let stepID: String?
    public let message: String

    public init(id: UUID = UUID(), timestamp: Date = Date(), source: LogSource, level: LogLevel,
                stepID: String? = nil, message: String) {
        self.id = id
        self.timestamp = timestamp
        self.source = source
        self.level = level
        self.stepID = stepID
        self.message = message
    }
}

/// Keeps compact status events and raw output lines in bounded in-memory buffers and persists the
/// (redacted) installer run to disk. All text is redacted before it is stored, and stored text is
/// re-redacted whenever the redactor changes, so a secret learned late never survives in memory.
public final class LogEngine: @unchecked Sendable {
    public static let maxRawEntries = 5_000
    public static let maxInstallerLogBytes = 5_000_000
    static let diagnosticRawLineLimit = 1_000

    public var maxRawEntries: Int { Self.maxRawEntries }
    public var maxInstallerLogBytes: Int { Self.maxInstallerLogBytes }

    private let installerLogURL: URL
    private let lock = NSLock()
    private var redactor: SecretRedactor
    private var compact: [LogEntry] = []
    private var raw: [LogEntry] = []
    private var fileHandle: FileHandle?
    private var fileSize = 0
    private let timestampFormatter: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    public init(installerLogURL: URL, redactor: SecretRedactor = SecretRedactor()) {
        self.installerLogURL = installerLogURL
        self.redactor = redactor
    }

    deinit { try? fileHandle?.close() }

    public func updateRedactor(_ redactor: SecretRedactor) {
        lock.lock(); defer { lock.unlock() }
        self.redactor = redactor
        compact = compact.map { redacted($0) }
        raw = raw.map { redacted($0) }
    }

    /// Clears the installer entries of the previous run from memory and starts a new section in the log file.
    public func startNewInstallerRun(header: String) {
        lock.lock(); defer { lock.unlock() }
        compact.removeAll { $0.source == .installer }
        raw.removeAll { $0.source == .installer }
        let line = "\n==== \(timestampFormatter.string(from: Date())) \(redactor.redact(header)) ====\n"
        write(line)
    }

    public func appendCompact(source: LogSource, level: LogLevel, stepID: String? = nil, message: String) {
        lock.lock(); defer { lock.unlock() }
        let entry = LogEntry(source: source, level: level, stepID: stepID, message: redactor.redact(message))
        compact.append(entry)
        trim(&compact)
        persist(entry)
    }

    public func appendRaw(source: LogSource, level: LogLevel = .raw, stepID: String? = nil, line: String) {
        lock.lock(); defer { lock.unlock() }
        let entry = LogEntry(source: source, level: level, stepID: stepID, message: redactor.redact(line))
        raw.append(entry)
        trim(&raw)
        persist(entry)
    }

    public func compactEntries(source: LogSource? = nil) -> [LogEntry] {
        lock.lock(); defer { lock.unlock() }
        return source.map { s in compact.filter { $0.source == s } } ?? compact
    }

    public func rawEntries(source: LogSource? = nil, search: String = "") -> [LogEntry] {
        lock.lock(); defer { lock.unlock() }
        return raw.filter { entry in
            (source == nil || entry.source == source)
                && (search.isEmpty || entry.message.range(of: search, options: .caseInsensitive) != nil)
        }
    }

    public func diagnosticReport(systemHeader: String) -> String {
        lock.lock(); defer { lock.unlock() }
        var out = ["=== Videowand Diagnose ===", redactor.redact(systemHeader), "", "--- Kompakt ---"]
        out += compact.map(format)
        out += ["", "--- Detail (letzte \(Self.diagnosticRawLineLimit) Zeilen) ---"]
        out += raw.suffix(Self.diagnosticRawLineLimit).map(format)
        // Final pass guards the whole report, whatever was stored.
        return redactor.redact(out.joined(separator: "\n")) + "\n"
    }

    // MARK: - Private (lock held)

    private func trim(_ entries: inout [LogEntry]) {
        if entries.count > Self.maxRawEntries { entries.removeFirst(entries.count - Self.maxRawEntries) }
    }

    private func redacted(_ e: LogEntry) -> LogEntry {
        LogEntry(id: e.id, timestamp: e.timestamp, source: e.source, level: e.level,
                 stepID: e.stepID, message: redactor.redact(e.message))
    }

    private func format(_ e: LogEntry) -> String {
        let step = e.stepID.map { " [\($0)]" } ?? ""
        return "\(timestampFormatter.string(from: e.timestamp)) [\(e.source.rawValue)] [\(e.level.rawValue)]\(step) \(e.message)"
    }

    /// Only installer output is persisted; player/worker logs already live in their own files.
    private func persist(_ entry: LogEntry) {
        guard entry.source == .installer else { return }
        write(format(entry) + "\n")
    }

    private func write(_ text: String) {
        let data = Data(text.utf8)
        guard openIfNeeded() else { return }
        if fileSize > 0, fileSize + data.count > Self.maxInstallerLogBytes {
            rotate()
            guard openIfNeeded() else { return }
        }
        do {
            try fileHandle?.write(contentsOf: data)
            fileSize += data.count
        } catch {
            try? fileHandle?.close()
            fileHandle = nil
        }
    }

    private func openIfNeeded() -> Bool {
        if fileHandle != nil { return true }
        let fm = FileManager.default
        do {
            try fm.createDirectory(at: installerLogURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            if !fm.fileExists(atPath: installerLogURL.path) {
                fm.createFile(atPath: installerLogURL.path, contents: nil)
            }
            let handle = try FileHandle(forWritingTo: installerLogURL)
            fileSize = Int(try handle.seekToEnd())
            fileHandle = handle
            return true
        } catch {
            return false
        }
    }

    /// Keeps one previous generation (`wall-installer.log.1`).
    private func rotate() {
        try? fileHandle?.close()
        fileHandle = nil
        let previous = installerLogURL.appendingPathExtension("1")
        let fm = FileManager.default
        try? fm.removeItem(at: previous)
        try? fm.moveItem(at: installerLogURL, to: previous)
        fileSize = 0
    }
}
