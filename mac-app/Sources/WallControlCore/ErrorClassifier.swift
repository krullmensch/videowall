import Foundation

public struct ActionableError: Equatable, Sendable {
    public let title: String
    public let reason: String
    public let suggestedFix: String
    public let relevantLines: [String]
    public let canRetryStep: Bool

    public init(title: String, reason: String, suggestedFix: String, relevantLines: [String], canRetryStep: Bool) {
        self.title = title
        self.reason = reason
        self.suggestedFix = suggestedFix
        self.relevantLines = relevantLines
        self.canRetryStep = canRetryStep
    }
}

/// Maps typical installer/build failures to German, actionable hints.
/// Expects lines that were already passed through `SecretRedactor`.
public enum ErrorClassifier {
    private static let maxRelevantLines = 6
    private static let fallbackTailLines = 8

    private struct Rule: Sendable {
        let title: String
        let reason: String
        let suggestedFix: String
        let matches: @Sendable (String) -> Bool
    }

    public static func classify(stepID: String, exitCode: Int32?, lines: [String]) -> ActionableError {
        for rule in rules {
            let hits = lines.filter(rule.matches)
            if !hits.isEmpty {
                return ActionableError(
                    title: rule.title, reason: rule.reason, suggestedFix: rule.suggestedFix,
                    relevantLines: Array(hits.prefix(maxRelevantLines)), canRetryStep: true)
            }
        }
        let tail = lines.filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }.suffix(fallbackTailLines)
        let code = exitCode.map { "Der Befehl endete mit Exit-Code \($0)." } ?? "Der Befehl wurde unerwartet beendet."
        return ActionableError(
            title: "Schritt „\(stepID)“ fehlgeschlagen",
            reason: code,
            suggestedFix: "Details im Detail-Log prüfen, dann den Schritt erneut ausführen. Hilft das nicht, den Diagnose-Export kopieren und weitergeben.",
            relevantLines: Array(tail), canRetryStep: true)
    }

    private static func regex(_ pattern: String) -> @Sendable (String) -> Bool {
        let re = try! NSRegularExpression(pattern: pattern, options: [.caseInsensitive])
        return { line in re.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)) != nil }
    }

    /// Any standalone `node` / `Node.js` (not `node-gyp`, `node-fetch`, `node_modules`, ...) followed by a version whose major is below 20.
    private static let nodeTooOld: @Sendable (String) -> Bool = {
        let re = try! NSRegularExpression(pattern: #"\bnode(?:\.js)?(?![-\w@/.])[^0-9\n]{0,20}v?(\d+)\.\d+"#, options: [.caseInsensitive])
        return { line in
            re.matches(in: line, range: NSRange(line.startIndex..., in: line)).contains { match in
                guard let r = Range(match.range(at: 1), in: line), let major = Int(line[r]) else { return false }
                return major < 20
            }
        }
    }()

    // Order matters: the first rule with a matching line wins.
    private static let rules: [Rule] = [
        Rule(title: "Homebrew fehlt",
             reason: "Der Befehl „brew“ wurde nicht gefunden. Homebrew installiert Node.js, pnpm und ffmpeg.",
             suggestedFix: "Homebrew von https://brew.sh installieren (Terminal-Befehl dort kopieren), danach Voraussetzungen erneut prüfen.",
             matches: regex(#"(brew: command not found|command not found: brew|brew: not found|homebrew[^\n]*(nicht gefunden|not found|fehlt))"#)),
        Rule(title: "Node.js ist zu alt (benötigt ≥ 20)",
             reason: "Es wurde eine Node.js-Version unter 20 gefunden – möglicherweise steht eine ältere Version früher im PATH.",
             suggestedFix: "Mit „brew install node“ aktuelles Node.js installieren, ältere Versionen (nvm, Installer) entfernen oder aus dem PATH nehmen, dann erneut prüfen.",
             matches: nodeTooOld),
        Rule(title: "Natives sharp-Modul fehlt oder passt nicht zur Architektur",
             reason: "Das Bildmodul „sharp“ konnte für diese CPU-Architektur (Intel/Apple Silicon) nicht geladen werden.",
             suggestedFix: "Im Repo „pnpm --filter '@videowand/worker...' --filter '{.}' install --force“ bzw. „pnpm rebuild sharp“ ausführen und den Schritt wiederholen.",
             matches: regex(#"(sharp[^\n]*(module|runtime|installation error|prebuilt|could not load|unsupported)|could not load the "sharp"|sharp-darwin)"#)),
        Rule(title: "TLS-/Zertifikatsfehler",
             reason: "Die verschlüsselte Verbindung zum Server konnte nicht aufgebaut werden (Zertifikat ungültig oder nicht vertrauenswürdig).",
             suggestedFix: "Server-URL und Uhrzeit des Macs prüfen; bei Hochschul-Proxy das Zertifikat im Schlüsselbund hinterlegen.",
             matches: regex(#"(ssl certificate|certificate verify|unable to get local issuer|\btls\b|ssl_error|ssl error|NSURLErrorDomain[^\n]*-120\d|self[- ]signed certificate|CERT_)"#)),
        Rule(title: "Server meldet HTTP 401 (nicht autorisiert)",
             reason: "Der Server hat das Geräte-Token abgelehnt.",
             suggestedFix: "Geräte-Token in der Konfiguration (worker.env) prüfen bzw. im Server-Adminbereich neu erzeugen und eintragen.",
             matches: regex(#"(unauthorized|http[^\n]*\b401\b|\b401\b[^\n]*(http|status)|status[^\n]*\b401\b)"#)),
        Rule(title: "Netzwerkfehler beim Laden von Paketen",
             reason: "pnpm/npm konnte die Registry nicht erreichen (offline, DNS oder Timeout).",
             suggestedFix: "Internetverbindung bzw. Proxy prüfen und den Schritt wiederholen.",
             matches: regex(#"(ERR_PNPM_(META_)?FETCH|ENOTFOUND|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|getaddrinfo|network is unreachable|offline|could not resolve host)"#)),
        Rule(title: "Swift-Build fehlgeschlagen",
             reason: "Der Swift-Compiler meldet einen Fehler beim Bauen des Players.",
             suggestedFix: "Xcode Command Line Tools prüfen (xcode-select --install) und Compiler-Meldung im Detail-Log lesen; bei NDI-Fehlern das NDI SDK for Apple installieren.",
             matches: regex(#"(\.swift:\d+(:\d+)?: error|error: emit-module command failed|error: fatalError|swift-build[^\n]*error|build failed|compilation failed)"#)),
        Rule(title: "launchctl-Fehler beim Laden des Dienstes",
             reason: "macOS hat das Laden bzw. Starten des LaunchAgents abgelehnt.",
             suggestedFix: "Dienst per „launchctl bootout gui/$(id -u)/<Label>“ entladen und Schritt wiederholen; Dateirechte von ~/Library/LaunchAgents prüfen.",
             matches: regex(#"(bootstrap failed|launchctl[^\n]*(error|failed|not permitted)|Operation not permitted|Could not find specified service|Input/output error)"#)),
    ]
}
