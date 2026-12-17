import Foundation

/// `pmset -g` values relevant for an always-on wall. Informational only; never blocks an installation.
public struct KioskStatus: Equatable, Sendable {
    public let sleepZero: Bool
    public let displaySleepZero: Bool
    public let diskSleepZero: Bool
    public let rawOutput: String

    public init(sleepZero: Bool, displaySleepZero: Bool, diskSleepZero: Bool, rawOutput: String) {
        self.sleepZero = sleepZero
        self.displaySleepZero = displaySleepZero
        self.diskSleepZero = diskSleepZero
        self.rawOutput = rawOutput
    }

    public var allZero: Bool { sleepZero && displaySleepZero && diskSleepZero }
}

public struct PrerequisiteReport: Equatable, Sendable {
    public let macOSVersion: String
    public let macOSSupported: Bool
    public let architecture: String
    public let xcodeCLTPresent: Bool
    public let homebrewPath: String?
    public let nodeVersion: String?
    public let nodeMajor: Int?
    public let pnpmVersion: String?
    public let ffmpegPresent: Bool
    public let ffprobePresent: Bool
    public let ndiSDKPath: String?
    public let kiosk: KioskStatus?

    public init(macOSVersion: String, macOSSupported: Bool, architecture: String, xcodeCLTPresent: Bool,
                homebrewPath: String?, nodeVersion: String?, nodeMajor: Int?, pnpmVersion: String?,
                ffmpegPresent: Bool, ffprobePresent: Bool, ndiSDKPath: String?, kiosk: KioskStatus?) {
        self.macOSVersion = macOSVersion
        self.macOSSupported = macOSSupported
        self.architecture = architecture
        self.xcodeCLTPresent = xcodeCLTPresent
        self.homebrewPath = homebrewPath
        self.nodeVersion = nodeVersion
        self.nodeMajor = nodeMajor
        self.pnpmVersion = pnpmVersion
        self.ffmpegPresent = ffmpegPresent
        self.ffprobePresent = ffprobePresent
        self.ndiSDKPath = ndiSDKPath
        self.kiosk = kiosk
    }

    public var nodeSupported: Bool { (nodeMajor ?? 0) >= PrerequisiteChecker.minimumNodeMajor }

    /// Homebrew formulae that would fix the missing or outdated tools, in install order.
    public var brewMissingTools: [String] {
        var tools: [String] = []
        if !nodeSupported { tools.append("node") }
        if pnpmVersion == nil { tools.append("pnpm") }
        if !ffmpegPresent || !ffprobePresent { tools.append("ffmpeg") }
        return tools
    }
}

/// Probes the machine for everything the installer needs. Every probe goes through the injected
/// `ProcessRunning` / `FileManager`, a failing probe means "absent" and nothing here ever throws.
public final class PrerequisiteChecker: @unchecked Sendable {
    public static let minimumMacOSMajor = 14
    public static let minimumNodeMajor = 20
    static let homebrewCandidates = ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"]
    static let defaultNDISDKPath = "/Library/NDI SDK for Apple"
    static let ndiHeader = "include/Processing.NDI.Lib.h"

    private let runner: ProcessRunning
    private let fileManager: FileManager
    private let environment: [String: String]
    private let lock = NSLock()
    private var lastReport: PrerequisiteReport?

    public init(processRunner: ProcessRunning, fileManager: FileManager = .default,
                environment: [String: String] = ProcessInfo.processInfo.environment) {
        self.runner = processRunner
        self.fileManager = fileManager
        self.environment = environment
    }

    /// Formulae missing according to the most recent `checkAll()` (empty before the first check).
    public var brewMissingTools: [String] {
        lock.lock(); defer { lock.unlock() }
        return lastReport?.brewMissingTools ?? []
    }

    public func checkAll() async -> PrerequisiteReport {
        let version = await output("/usr/bin/sw_vers", ["-productVersion"])
            ?? Self.versionString(ProcessInfo.processInfo.operatingSystemVersion)
        let major = Int(version.split(separator: ".").first ?? "") ?? 0
        let architecture = await output("/usr/bin/uname", ["-m"]) ?? "unknown"
        let clt = await output("/usr/bin/xcode-select", ["-p"]) != nil
        var brew: String?
        for candidate in Self.homebrewCandidates {
            if await output(candidate, ["--version"]) != nil { brew = candidate; break }
        }
        let nodeVersion = await output("node", ["-v"])
        let pnpmVersion = await output("pnpm", ["-v"])
        let ffmpeg = await output("ffmpeg", ["-version"]) != nil
        let ffprobe = await output("ffprobe", ["-version"]) != nil

        let report = PrerequisiteReport(
            macOSVersion: version, macOSSupported: major >= Self.minimumMacOSMajor, architecture: architecture,
            xcodeCLTPresent: clt, homebrewPath: brew, nodeVersion: nodeVersion,
            nodeMajor: nodeVersion.flatMap(Self.nodeMajor), pnpmVersion: pnpmVersion,
            ffmpegPresent: ffmpeg, ffprobePresent: ffprobe, ndiSDKPath: detectNDISDK(), kiosk: await kioskStatus())
        store(report)
        return report
    }

    private func store(_ report: PrerequisiteReport) {
        lock.lock(); defer { lock.unlock() }
        lastReport = report
    }

    /// `$NDI_SDK_DIR` first (as `player/Package.swift` does), then the default SDK location.
    public func detectNDISDK() -> String? {
        var candidates: [String] = []
        if let dir = environment["NDI_SDK_DIR"], !dir.isEmpty { candidates.append(dir) }
        candidates.append(Self.defaultNDISDKPath)
        return candidates.first { dir in
            fileManager.fileExists(atPath: URL(fileURLWithPath: dir).appendingPathComponent(Self.ndiHeader).path)
        }
    }

    /// Reads `pmset -g`; `nil` when it cannot be read.
    public func kioskStatus() async -> KioskStatus? {
        guard let out = try? await runner.run(executable: "/usr/bin/pmset", arguments: ["-g"], workingDirectory: nil,
                                              environment: [:], onLine: nil),
              out.exitCode == 0 else { return nil }
        return Self.parsePmset(out.stdout)
    }

    static func parsePmset(_ text: String) -> KioskStatus {
        var values: [String: Int] = [:]
        for line in text.split(whereSeparator: \.isNewline) {
            let parts = line.split(whereSeparator: { $0 == " " || $0 == "\t" })
            guard parts.count >= 2, let value = Int(parts[1]) else { continue }
            // Keys are case-sensitive: "Sleep On Power Button" must not count as "sleep".
            values[String(parts[0])] = value
        }
        return KioskStatus(sleepZero: values["sleep"] == 0, displaySleepZero: values["displaysleep"] == 0,
                           diskSleepZero: values["disksleep"] == 0, rawOutput: text)
    }

    static func nodeMajor(_ version: String) -> Int? {
        let digits = version.trimmingCharacters(in: .whitespaces).drop(while: { $0 == "v" || $0 == "V" })
        return Int(digits.split(separator: ".").first ?? "")
    }

    /// First trimmed stdout line of a successful run, `nil` when the tool is missing or fails.
    private func output(_ executable: String, _ arguments: [String]) async -> String? {
        guard let out = try? await runner.run(executable: executable, arguments: arguments, workingDirectory: nil,
                                              environment: [:], onLine: nil),
              out.exitCode == 0 else { return nil }
        let text = out.stdout.isEmpty ? out.stderr : out.stdout
        let line = text.split(whereSeparator: \.isNewline).first.map(String.init) ?? ""
        return line.trimmingCharacters(in: .whitespaces)
    }

    private static func versionString(_ v: OperatingSystemVersion) -> String {
        "\(v.majorVersion).\(v.minorVersion).\(v.patchVersion)"
    }
}
