import Foundation

public struct CommandOutput: Sendable, Equatable {
    public let exitCode: Int32
    public let stdout: String
    public let stderr: String

    public init(exitCode: Int32, stdout: String, stderr: String) {
        self.exitCode = exitCode
        self.stdout = stdout
        self.stderr = stderr
    }
}

public enum ProcessStream: String, Sendable {
    case stdout, stderr
}

public enum ProcessRunnerError: Error, Equatable, Sendable {
    case executableNotFound(String)
    case launchFailed(String)
}

public protocol ProcessRunning: Sendable {
    func run(
        executable: String,
        arguments: [String],
        workingDirectory: URL?,
        environment: [String: String],
        onLine: (@Sendable (ProcessStream, String) -> Void)?
    ) async throws -> CommandOutput
}

/// Runs child processes with a fixed Homebrew-aware PATH, streams output line by line and
/// terminates the child (SIGTERM, then SIGKILL after 0.5 s) when the calling task is cancelled.
/// A cancelled run throws `CancellationError`.
public final class LiveProcessRunner: ProcessRunning {
    public static let standardPath = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    static let killGrace: TimeInterval = 0.5
    static let drainTimeout: TimeInterval = 1.0

    public init() {}

    public func run(
        executable: String,
        arguments: [String],
        workingDirectory: URL?,
        environment: [String: String],
        onLine: (@Sendable (ProcessStream, String) -> Void)?
    ) async throws -> CommandOutput {
        let executableURL = try Self.resolve(executable)
        let process = Process()
        process.executableURL = executableURL
        process.arguments = arguments
        process.currentDirectoryURL = workingDirectory
        var env = ProcessInfo.processInfo.environment
        for (key, value) in environment { env[key] = value }
        env["PATH"] = Self.standardPath
        process.environment = env

        let execution = Execution(process: process, onLine: onLine)
        let output = try await withTaskCancellationHandler {
            try await execution.start()
        } onCancel: {
            execution.cancel()
        }
        if execution.wasCancelled { throw CancellationError() }
        return output
    }

    private static func resolve(_ executable: String) throws -> URL {
        let fm = FileManager.default
        if executable.contains("/") {
            guard fm.isExecutableFile(atPath: executable) else { throw ProcessRunnerError.executableNotFound(executable) }
            return URL(fileURLWithPath: executable)
        }
        for dir in standardPath.split(separator: ":") {
            let candidate = "\(dir)/\(executable)"
            if fm.isExecutableFile(atPath: candidate) { return URL(fileURLWithPath: candidate) }
        }
        throw ProcessRunnerError.executableNotFound(executable)
    }
}

/// One child-process run: owns the pipes, line splitting and the cancel state machine.
private final class Execution: @unchecked Sendable {
    private let process: Process
    private let onLine: (@Sendable (ProcessStream, String) -> Void)?
    private let stdoutPipe = Pipe()
    private let stderrPipe = Pipe()
    private let eofGroup = DispatchGroup()

    private let lock = NSLock()
    private var cancelled = false
    private var launched = false
    private var finished = false
    private var stdoutAll = Data()
    private var stdoutPending = Data()
    private var stderrAll = Data()
    private var stderrPending = Data()
    private var eofSeen: Set<ProcessStream> = []

    init(process: Process, onLine: (@Sendable (ProcessStream, String) -> Void)?) {
        self.process = process
        self.onLine = onLine
    }

    var wasCancelled: Bool { lock.lock(); defer { lock.unlock() }; return cancelled }

    func cancel() {
        lock.lock()
        if finished { lock.unlock(); return }
        cancelled = true
        let running = launched
        lock.unlock()
        guard running else { return }
        process.terminate() // SIGTERM
        DispatchQueue.global().asyncAfter(deadline: .now() + LiveProcessRunner.killGrace) { [process, weak self] in
            guard let self, !self.isFinished, process.isRunning else { return }
            kill(process.processIdentifier, SIGKILL)
        }
    }

    private var isFinished: Bool { lock.lock(); defer { lock.unlock() }; return finished }

    func start() async throws -> CommandOutput {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<CommandOutput, Error>) in
            process.standardInput = FileHandle.nullDevice
            process.standardOutput = stdoutPipe
            process.standardError = stderrPipe
            install(stdoutPipe, as: .stdout)
            install(stderrPipe, as: .stderr)

            process.terminationHandler = { [self] proc in
                proc.terminationHandler = nil
                DispatchQueue.global().async { [self] in
                    // A grandchild that inherited the pipes could keep them open; do not wait forever.
                    if eofGroup.wait(timeout: .now() + LiveProcessRunner.drainTimeout) == .timedOut {
                        releasePipes()
                    } else {
                        try? stdoutPipe.fileHandleForReading.close()
                        try? stderrPipe.fileHandleForReading.close()
                    }
                    let tails = finish()
                    for (stream, line) in tails { onLine?(stream, line) }
                    continuation.resume(returning: snapshot(exitCode: proc.terminationStatus))
                }
            }

            lock.lock()
            if cancelled {
                finished = true
                lock.unlock()
                process.terminationHandler = nil
                releasePipes()
                continuation.resume(throwing: CancellationError())
                return
            }
            do {
                try process.run()
                launched = true
                lock.unlock()
            } catch {
                finished = true
                lock.unlock()
                process.terminationHandler = nil
                releasePipes()
                continuation.resume(throwing: ProcessRunnerError.launchFailed(error.localizedDescription))
                return
            }
            // Parent must drop its copy of the write ends, otherwise EOF never arrives.
            try? stdoutPipe.fileHandleForWriting.close()
            try? stderrPipe.fileHandleForWriting.close()
        }
    }

    private func install(_ pipe: Pipe, as stream: ProcessStream) {
        eofGroup.enter()
        pipe.fileHandleForReading.readabilityHandler = { [self] handle in
            let data = handle.availableData
            if data.isEmpty {
                handle.readabilityHandler = nil
                markEOF(stream)
                return
            }
            for line in append(data, to: stream) { onLine?(stream, line) }
        }
    }

    /// Detaches the read handlers (breaking their strong capture of `self`), balances the EOF group
    /// and closes both pipes. Idempotent; safe whether or not EOF was seen.
    private func releasePipes() {
        for (pipe, stream) in [(stdoutPipe, ProcessStream.stdout), (stderrPipe, .stderr)] {
            pipe.fileHandleForReading.readabilityHandler = nil
            markEOF(stream)
            try? pipe.fileHandleForReading.close()
            try? pipe.fileHandleForWriting.close()
        }
    }

    private func markEOF(_ stream: ProcessStream) {
        lock.lock()
        let first = eofSeen.insert(stream).inserted
        lock.unlock()
        if first { eofGroup.leave() }
    }

    private func append(_ data: Data, to stream: ProcessStream) -> [String] {
        lock.lock(); defer { lock.unlock() }
        switch stream {
        case .stdout:
            return Self.appendChunk(data, all: &stdoutAll, pending: &stdoutPending)
        case .stderr:
            return Self.appendChunk(data, all: &stderrAll, pending: &stderrPending)
        }
    }

    private static func appendChunk(_ data: Data, all: inout Data, pending: inout Data) -> [String] {
        all.append(data)
        pending.append(data)
        var lines: [String] = []
        while let newline = pending.firstIndex(of: 0x0A) {
            lines.append(decodeLine(pending[pending.startIndex..<newline]))
            pending.removeSubrange(pending.startIndex...newline)
        }
        return lines
    }

    /// Marks the run finished and returns any unterminated trailing lines.
    private func finish() -> [(ProcessStream, String)] {
        lock.lock(); defer { lock.unlock() }
        finished = true
        var tails: [(ProcessStream, String)] = []
        if !stdoutPending.isEmpty {
            tails.append((.stdout, Self.decodeLine(stdoutPending)))
            stdoutPending.removeAll(keepingCapacity: false)
        }
        if !stderrPending.isEmpty {
            tails.append((.stderr, Self.decodeLine(stderrPending)))
            stderrPending.removeAll(keepingCapacity: false)
        }
        return tails
    }

    private func snapshot(exitCode: Int32) -> CommandOutput {
        lock.lock(); defer { lock.unlock() }
        return CommandOutput(
            exitCode: exitCode,
            stdout: String(decoding: stdoutAll, as: UTF8.self),
            stderr: String(decoding: stderrAll, as: UTF8.self))
    }

    private static func decodeLine(_ bytes: Data) -> String {
        var slice = bytes
        if slice.last == 0x0D { slice = slice.dropLast() }
        return String(decoding: slice, as: UTF8.self)
    }
}
