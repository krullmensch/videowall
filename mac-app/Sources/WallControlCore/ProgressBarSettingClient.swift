import Foundation

public enum ProgressBarSettingError: Error, Equatable, Sendable {
    case invalidURL
    case unauthorized
    case httpError(status: Int)
    case invalidResponse
    case unreachable(String)

    /// German one-liner for the UI.
    public var message: String {
        switch self {
        case .invalidURL: return "Server-URL fehlt oder ist ungültig."
        case .unauthorized: return "Der Server lehnt das Geräte-Token ab."
        case .httpError(404): return "Der Server kennt den Schalter noch nicht. Bitte den Server aktualisieren."
        case .httpError(let status): return "Der Server antwortet mit HTTP \(status)."
        case .invalidResponse: return "Unerwartete Antwort vom Server."
        case .unreachable(let reason): return "Server nicht erreichbar: \(reason)"
        }
    }
}

/// Changes the shared server setting `laufzeitbalken` with `PUT /api/device/laufzeitbalken`.
public final class ProgressBarSettingClient: Sendable {
    static let path = "/api/device/laufzeitbalken"

    private let transport: ServerConnectionTester.HTTPTransport

    /// - Parameter transport: injectable for tests; defaults to an ephemeral `URLSession` with a 10 s timeout.
    public init(transport: ServerConnectionTester.HTTPTransport? = nil) {
        self.transport = transport ?? ServerConnectionTester.urlSessionTransport()
    }

    public func setEnabled(_ enabled: Bool, serverURL: String, token: String) async -> Result<Bool, ProgressBarSettingError> {
        struct Body: Codable { let aktiv: Bool }
        guard let url = ServerConnectionTester.apiURL(from: serverURL, path: Self.path) else { return .failure(.invalidURL) }
        var request = URLRequest(url: url, timeoutInterval: ServerConnectionTester.timeout)
        request.httpMethod = "PUT"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.httpBody = try? JSONEncoder().encode(Body(aktiv: enabled))
        do {
            let (data, response) = try await transport(request)
            switch response.statusCode {
            case 200:
                guard let body = try? JSONDecoder().decode(Body.self, from: data) else { return .failure(.invalidResponse) }
                return .success(body.aktiv)
            case 401:
                return .failure(.unauthorized)
            default:
                return .failure(.httpError(status: response.statusCode))
            }
        } catch {
            return .failure(.unreachable(error.localizedDescription))
        }
    }
}

/// What the switch shows: the requested value until a status snapshot confirms it, at most
/// `confirmationTimeout` (the worker needs a moment to write it into `playlist.json`).
public struct ProgressBarSwitchState: Equatable, Sendable {
    public static let confirmationTimeout: TimeInterval = 20

    private var pending: Bool?
    public private(set) var isSending = false
    public private(set) var errorMessage: String?

    public init() {}

    public func isOn(reported: Bool) -> Bool { pending ?? reported }

    public mutating func begin(_ value: Bool) {
        pending = value
        isSending = true
        errorMessage = nil
    }

    public mutating func succeed() { isSending = false }

    public mutating func fail(_ message: String) {
        pending = nil
        isSending = false
        errorMessage = message
    }

    public mutating func reconcile(reported: Bool) {
        if pending == reported { pending = nil }
    }

    public mutating func expire() { pending = nil }
}
