import Foundation

public enum ServiceRunState: String, Equatable, Sendable {
    case notInstalled, stopped, running, crashLoop, unknown
}

public struct ServiceState: Equatable, Sendable {
    public let label: String
    public let runState: ServiceRunState
    public let pid: Int?
    public let lastExitCode: Int32?
    public let detail: String

    public init(label: String, runState: ServiceRunState, pid: Int? = nil, lastExitCode: Int32? = nil, detail: String) {
        self.label = label
        self.runState = runState
        self.pid = pid
        self.lastExitCode = lastExitCode
        self.detail = detail
    }
}

public enum LegacyBinaryStatus: Equatable, Sendable {
    case none
    case removedAutomatically([URL])
    case requiresManualSudoCleanup([URL])
}

public enum ServiceManagerError: Error, Equatable, Sendable {
    case commandFailed(command: String, exitCode: Int32, stderr: String)
    case notInstalled(label: String)
    case writeFailed(path: String, reason: String)
}

/// Manages the per-user LaunchAgents through `launchctl` in the `gui/<uid>` domain. All process calls go
/// through the injected `ProcessRunning`, so the logic is testable without touching launchd.
public final class ServiceManager: Sendable {
    static let launchctl = "/bin/launchctl"
    static let plutil = "/usr/bin/plutil"
    /// `launchctl bootout` exit codes for "service is not loaded": 3 (No such process), 113 (Could not find service).
    private static let notLoadedExitCodes: Set<Int32> = [3, 113]
    /// `launchctl bootstrap` fails with 5 while the booted-out process is still exiting. 50 tries at 0.5 s
    /// outlast launchd's default 20 s exit timeout.
    private static let bootstrapBusyExitCode: Int32 = 5
    private static let bootstrapAttempts = 50
    /// Consecutive non-zero exits that turn a not-running job into a crash loop.
    private static let crashLoopRunThreshold = 3

    private let paths: ControlPaths
    private let runner: ProcessRunning
    private let domain: String
    private let bootstrapRetryDelay: UInt64

    public init(paths: ControlPaths, runner: ProcessRunning, uid: uid_t = getuid(),
                bootstrapRetryDelay: UInt64 = 500_000_000) {
        self.bootstrapRetryDelay = bootstrapRetryDelay
        self.paths = paths
        self.runner = runner
        self.domain = "gui/\(uid)"
    }

    // MARK: plist rendering & status parsing

    /// Substitutes `__HOME__` and `__BIN_DIR__` in a `deploy/mac/*.plist` template (values are XML-escaped).
    public func renderPlist(template: String, homePath: String, binPath: String) -> String {
        template
            .replacingOccurrences(of: "__HOME__", with: Self.xmlEscape(homePath))
            .replacingOccurrences(of: "__BIN_DIR__", with: Self.xmlEscape(binPath))
    }

    /// Interprets `launchctl print gui/<uid>/<label>` output. Never throws; unrecognised output is `.unknown`.
    public func parseLaunchctlPrint(_ output: String, label: String) -> ServiceState {
        var fields: [String: String] = [:]
        for line in output.split(whereSeparator: \.isNewline) {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            guard let range = trimmed.range(of: " = ") else { continue }
            let key = String(trimmed[trimmed.startIndex..<range.lowerBound])
            if fields[key] == nil { fields[key] = String(trimmed[range.upperBound...]) }
        }
        guard let state = fields["state"] else {
            return ServiceState(label: label, runState: .unknown, detail: "Status nicht lesbar")
        }
        let pid = fields["pid"].flatMap { Int($0) }
        let lastExit = fields["last exit code"].flatMap { Int32($0) } // "(never exited)" -> nil
        let runs = fields["runs"].flatMap { Int($0) } ?? 0

        if state == "running" {
            let detail = pid.map { "läuft (PID \($0))" } ?? "läuft"
            return ServiceState(label: label, runState: .running, pid: pid, lastExitCode: lastExit, detail: detail)
        }
        if let code = lastExit, code != 0, state == "spawn scheduled" || runs >= Self.crashLoopRunThreshold {
            return ServiceState(label: label, runState: .crashLoop, lastExitCode: code,
                                detail: "startet wiederholt neu (letzter Exit-Code \(code), \(runs) Läufe)")
        }
        let detail = lastExit.map { "gestoppt (letzter Exit-Code \($0))" } ?? "gestoppt"
        return ServiceState(label: label, runState: .stopped, lastExitCode: lastExit, detail: detail)
    }

    // MARK: launchctl operations

    public func status(label: String) async -> ServiceState {
        guard FileManager.default.fileExists(atPath: plistURL(label).path) else {
            return ServiceState(label: label, runState: .notInstalled, detail: "nicht installiert")
        }
        do {
            let out = try await launchctl(["print", "\(domain)/\(label)"])
            guard out.exitCode == 0 else {
                return ServiceState(label: label, runState: .stopped, detail: "installiert, nicht geladen")
            }
            return parseLaunchctlPrint(out.stdout, label: label)
        } catch {
            return ServiceState(label: label, runState: .unknown, detail: "launchctl nicht ausführbar")
        }
    }

    /// Writes the (lint-checked) plist, reloads it and enables the service.
    public func installAndStart(label: String, plistContent: String) async throws {
        let plist = try await writePlist(label: label, content: plistContent)
        _ = try? await launchctl(["bootout", "\(domain)/\(label)"]) // a stale load would make bootstrap fail
        try await bootstrap(plist)
        try await require(["enable", "\(domain)/\(label)"])
    }

    /// Writes the plist for a service that must not run yet (e.g. worker without server URL / token).
    public func installDisabled(label: String, plistContent: String) async throws {
        _ = try await writePlist(label: label, content: plistContent)
        _ = try? await launchctl(["bootout", "\(domain)/\(label)"])
    }

    /// Restarts immediately (`kickstart -k`); a service that is installed but not loaded is bootstrapped instead.
    public func restart(label: String) async throws {
        let out = try await launchctl(["kickstart", "-k", "\(domain)/\(label)"])
        if out.exitCode == 0 { return }
        let plist = plistURL(label)
        guard FileManager.default.fileExists(atPath: plist.path) else {
            throw ServiceManagerError.notInstalled(label: label)
        }
        try await bootstrap(plist)
        try await require(["enable", "\(domain)/\(label)"])
    }

    public func stop(label: String) async throws {
        let out = try await launchctl(["bootout", "\(domain)/\(label)"])
        guard out.exitCode == 0 || Self.notLoadedExitCodes.contains(out.exitCode) else {
            throw Self.failure(["bootout", "\(domain)/\(label)"], out, tool: "launchctl")
        }
    }

    /// Adds or removes the `de.hochschule.wall-control` LaunchAgent that opens the app in the menu bar at login.
    /// Neither direction touches launchd's runtime state: enabling must not start a second app instance and
    /// disabling must not boot out (kill) the app that is currently running.
    public func setMenuBarAutostart(enabled: Bool) async throws {
        let label = ControlPaths.controlLabel
        guard enabled else {
            let plist = plistURL(label)
            if FileManager.default.fileExists(atPath: plist.path) {
                do { try FileManager.default.removeItem(at: plist) } catch {
                    throw ServiceManagerError.writeFailed(path: plist.path, reason: error.localizedDescription)
                }
            }
            return
        }
        let executable = paths.controlAppBundleURL.appendingPathComponent("Contents/MacOS/VideowandApp").path
        let dict: [String: Any] = [
            "Label": label,
            "ProgramArguments": [executable, "--menubar"],
            "RunAtLoad": true,
            "KeepAlive": false,
            "ProcessType": "Interactive",
        ]
        let data = try PropertyListSerialization.data(fromPropertyList: dict, format: .xml, options: 0)
        _ = try await writePlist(label: label, content: String(decoding: data, as: UTF8.self))
    }

    /// Removes the old `/usr/local/bin/wall-*` binaries when possible; reports those that need `sudo rm`.
    /// Never throws: a root-owned directory is an expected outcome, not an error.
    public func reconcileLegacyBinaries() -> LegacyBinaryStatus {
        let fm = FileManager.default
        var removed: [URL] = []
        var blocked: [URL] = []
        for url in [paths.legacyPlayerBinURL, paths.legacyWorkerBinURL] {
            // attributesOfItem also sees broken symlinks, which fileExists would skip.
            guard (try? fm.attributesOfItem(atPath: url.path)) != nil else { continue }
            do {
                try fm.removeItem(at: url)
                removed.append(url)
            } catch {
                blocked.append(url)
            }
        }
        if !blocked.isEmpty { return .requiresManualSudoCleanup(blocked) }
        return removed.isEmpty ? .none : .removedAutomatically(removed)
    }

    // MARK: helpers

    private func plistURL(_ label: String) -> URL {
        paths.launchAgentsDirectory.appendingPathComponent("\(label).plist")
    }

    private func launchctl(_ arguments: [String]) async throws -> CommandOutput {
        try await runner.run(executable: Self.launchctl, arguments: arguments,
                             workingDirectory: nil, environment: [:], onLine: nil)
    }

    private func require(_ arguments: [String]) async throws {
        let out = try await launchctl(arguments)
        guard out.exitCode == 0 else { throw Self.failure(arguments, out, tool: "launchctl") }
    }

    private func bootstrap(_ plist: URL) async throws {
        let arguments = ["bootstrap", domain, plist.path]
        for _ in 1..<Self.bootstrapAttempts {
            let out = try await launchctl(arguments)
            if out.exitCode == 0 { return }
            guard out.exitCode == Self.bootstrapBusyExitCode else {
                throw Self.failure(arguments, out, tool: "launchctl")
            }
            try await Task.sleep(nanoseconds: bootstrapRetryDelay)
        }
        try await require(arguments)
    }

    /// Writes `<label>.plist` via a lint-checked `.tmp` file so an invalid plist never replaces a working one.
    private func writePlist(label: String, content: String) async throws -> URL {
        let fm = FileManager.default
        let target = plistURL(label)
        let tmp = URL(fileURLWithPath: target.path + ".tmp")
        do {
            try fm.createDirectory(at: paths.launchAgentsDirectory, withIntermediateDirectories: true)
            try Data(content.utf8).write(to: tmp)
        } catch {
            throw ServiceManagerError.writeFailed(path: target.path, reason: error.localizedDescription)
        }
        do {
            let lint = try await runner.run(executable: Self.plutil, arguments: ["-lint", tmp.path],
                                            workingDirectory: nil, environment: [:], onLine: nil)
            guard lint.exitCode == 0 else { throw Self.failure(["-lint", tmp.path], lint, tool: "plutil") }
            guard rename(tmp.path, target.path) == 0 else {
                throw ServiceManagerError.writeFailed(path: target.path, reason: String(cString: strerror(errno)))
            }
        } catch {
            try? fm.removeItem(at: tmp)
            throw error
        }
        return target
    }

    private static func failure(_ arguments: [String], _ out: CommandOutput, tool: String) -> ServiceManagerError {
        let detail = out.stderr.isEmpty ? out.stdout : out.stderr
        return .commandFailed(command: ([tool] + arguments).joined(separator: " "), exitCode: out.exitCode,
                              stderr: detail.trimmingCharacters(in: .whitespacesAndNewlines))
    }

    private static func xmlEscape(_ value: String) -> String {
        value.replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
    }
}
