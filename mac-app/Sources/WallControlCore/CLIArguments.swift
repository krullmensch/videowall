import Foundation

public enum LaunchMode: Equatable, Sendable { case gui, menubar, cli, help }

public struct CLIOptions: Equatable, Sendable {
    public let mode: LaunchMode
    public let serverURL: String?
    public let deviceToken: String?
    public let mediaDir: String?
    public let binDir: String?
    public let repoPath: String?
    public let skipConnectionTest: Bool
    public let requireNDI: Bool
    public let nonInteractive: Bool
    public let verbose: Bool

    public init(mode: LaunchMode = .gui, serverURL: String? = nil, deviceToken: String? = nil, mediaDir: String? = nil,
                binDir: String? = nil, repoPath: String? = nil, skipConnectionTest: Bool = false,
                requireNDI: Bool = false, nonInteractive: Bool = false, verbose: Bool = false) {
        self.mode = mode
        self.serverURL = serverURL
        self.deviceToken = deviceToken
        self.mediaDir = mediaDir
        self.binDir = binDir
        self.repoPath = repoPath
        self.skipConnectionTest = skipConnectionTest
        self.requireNDI = requireNDI
        self.nonInteractive = nonInteractive
        self.verbose = verbose
    }
}

/// A command line the parser rejects. The caller prints the message plus `usageText` and exits with `64` (`EX_USAGE`).
public enum CLIArgumentsError: Error, Equatable, Sendable, LocalizedError {
    case missingValue(flag: String)
    case unknownArgument(String)
    case conflictingModes

    public var errorDescription: String? {
        switch self {
        case .missingValue(let flag): return "Für \(flag) fehlt der Wert."
        case .unknownArgument(let arg): return "Unbekanntes Argument: \(arg)"
        case .conflictingModes: return "--cli und --menubar schließen sich gegenseitig aus."
        }
    }
}

public enum CLIArgumentsParser {
    public static let serverURLEnvironmentKey = "WALL_SERVER_URL"
    public static let deviceTokenEnvironmentKey = "WALL_DEVICE_TOKEN"

    private static let valueFlags: Set<String> = ["--server-url", "--device-token", "--media-dir", "--bin-dir", "--repo"]

    /// `args` are the arguments after the executable name (`CommandLine.arguments.dropFirst()`).
    /// Flags win over the `WALL_SERVER_URL` / `WALL_DEVICE_TOKEN` environment; a repeated flag overrides an earlier one.
    public static func parse(_ args: [String], environment: [String: String]) throws -> CLIOptions {
        var cli = false, menubar = false, help = false
        var values: [String: String] = [:]
        var skipConnectionTest = false, requireNDI = false, nonInteractive = false, verbose = false

        var index = 0
        while index < args.count {
            let arg = args[index]
            index += 1
            let flag: String
            var inlineValue: String?
            if let eq = arg.firstIndex(of: "="), arg.hasPrefix("--"), valueFlags.contains(String(arg[..<eq])) {
                flag = String(arg[..<eq])
                inlineValue = String(arg[arg.index(after: eq)...])
            } else {
                flag = arg
            }

            if valueFlags.contains(flag) {
                let value: String?
                if let inlineValue {
                    value = inlineValue
                } else if index < args.count, !args[index].hasPrefix("--") {
                    value = args[index]
                    index += 1
                } else {
                    value = nil
                }
                guard let value, !value.isEmpty else { throw CLIArgumentsError.missingValue(flag: flag) }
                values[flag] = value
                continue
            }
            switch flag {
            case "--cli": cli = true
            case "--menubar": menubar = true
            case "--help", "-h": help = true
            case "--skip-connection-test": skipConnectionTest = true
            case "--require-ndi": requireNDI = true
            case "--non-interactive": nonInteractive = true
            case "--verbose": verbose = true
            default: throw CLIArgumentsError.unknownArgument(arg)
            }
        }
        if cli && menubar && !help { throw CLIArgumentsError.conflictingModes }

        return CLIOptions(
            mode: help ? .help : cli ? .cli : menubar ? .menubar : .gui,
            serverURL: values["--server-url"] ?? nonEmpty(environment[serverURLEnvironmentKey]),
            deviceToken: values["--device-token"] ?? nonEmpty(environment[deviceTokenEnvironmentKey]),
            mediaDir: values["--media-dir"], binDir: values["--bin-dir"], repoPath: values["--repo"],
            skipConnectionTest: skipConnectionTest, requireNDI: requireNDI,
            nonInteractive: nonInteractive, verbose: verbose)
    }

    private static func nonEmpty(_ value: String?) -> String? {
        guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else { return nil }
        return trimmed
    }

    public static let usageText = """
    Verwendung: VideowandApp [--cli | --menubar] [Optionen]

    Startarten:
      (ohne Modus)             Fenster-App (Installation oder Status-Dashboard)
      --menubar                Menubar-Ampel ohne Fenster (Login-Autostart)
      --cli                    Installation/Update im Terminal, ohne Fenster (SSH, Skripte)
      -h, --help               Diese Hilfe

    Optionen:
      --repo <pfad>            Repo-Pfad (wird für spätere Aufrufe gespeichert)
      --server-url <URL>       Server-URL (alternativ Umgebungsvariable WALL_SERVER_URL)
      --device-token <TOKEN>   Geräte-Token (alternativ Umgebungsvariable WALL_DEVICE_TOKEN;
                               die Variable ist sicherer, Argumente sind per „ps“ sichtbar)
      --media-dir <pfad>       Medienordner
      --bin-dir <pfad>         Ordner für die Launcher (wall-worker, wall-player)
      --skip-connection-test   Verbindungstest zum Server überspringen
      --require-ndi            Ohne NDI SDK for Apple abbrechen (sonst nur Warnung)
      --non-interactive        Nie nachfragen; fehlende URL/Token lassen den Worker unkonfiguriert
      --verbose                Detail-Log zusätzlich auf stdout ausgeben

    Exit-Codes (--cli):
      0   Erfolg (auch mit Warnung, z. B. fehlendes NDI SDK)
      1   Technischer Fehler (Details in ~/Library/Logs/wall-installer.log)
      2   Manuelle Voraussetzung fehlt (Homebrew oder – mit --require-ndi – das NDI SDK)
      64  Ungültige Aufrufargumente
    """
}
