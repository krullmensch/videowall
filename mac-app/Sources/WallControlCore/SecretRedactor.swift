import Foundation

/// Deterministically masks device tokens before text is shown, copied or persisted.
public struct SecretRedactor: Sendable {
    public static let placeholder = "***REDACTED***"

    /// Known secret values, longest first so a secret that contains another is masked completely.
    private let secrets: [String]

    public init(secrets: [String] = []) {
        let unique = Set(secrets.filter { !$0.isEmpty })
        self.secrets = unique.sorted { $0.count != $1.count ? $0.count > $1.count : $0 < $1 }
    }

    public func adding(secret: String) -> SecretRedactor {
        SecretRedactor(secrets: secrets + [secret])
    }

    public func redact(_ text: String) -> String {
        var result = text
        for secret in secrets {
            result = result.replacingOccurrences(of: secret, with: Self.placeholder)
        }
        for rule in Self.rules {
            let range = NSRange(result.startIndex..., in: result)
            result = rule.regex.stringByReplacingMatches(
                in: result, options: [], range: range, withTemplate: rule.template)
        }
        return result
    }

    private struct Rule {
        let regex: NSRegularExpression
        let template: String
    }

    // A value is either quoted (may contain spaces) or a run of non-space, non-quote characters.
    private static let value = #"(?:"[^"]*"|'[^']*'|[^\s"']+)"#

    private static let rules: [Rule] = [
        // Authorization: Bearer <token>   (also JSON-style and bare "Bearer <token>")
        (#"(\bBearer\s+)[^\s"']+"#, "$1\(placeholder)"),
        // --device-token <token> / --device-token=<token>
        (#"(--device-token(?:=|\s+))"# + value, "$1\(placeholder)"),
        // WALL_DEVICE_TOKEN=<token>
        (#"(\bWALL_DEVICE_TOKEN\s*=\s*)"# + value, "$1\(placeholder)"),
    ].map { pattern, template in
        // Patterns are literals above; a failure here is a programmer error.
        Rule(regex: try! NSRegularExpression(pattern: pattern, options: [.caseInsensitive]), template: template)
    }
}
