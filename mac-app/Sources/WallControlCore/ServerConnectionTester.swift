import Foundation

public enum ServerTestResult: Equatable, Sendable {
    case connected(playlistCount: Int)
    case unauthorized
    case httpError(status: Int)
    case tlsError(String)
    case unreachable(String)
    case invalidURL
}

/// Performs one `GET <serverUrl>/api/device/playlist` with the device token and classifies the outcome.
public final class ServerConnectionTester: Sendable {
    public typealias HTTPTransport = @Sendable (URLRequest) async throws -> (Data, HTTPURLResponse)

    public static let timeout: TimeInterval = 10
    static let playlistPath = "/api/device/playlist"

    private static let tlsErrorCodes: Set<URLError.Code> = [
        .secureConnectionFailed, .serverCertificateHasBadDate, .serverCertificateUntrusted,
        .serverCertificateHasUnknownRoot, .serverCertificateNotYetValid,
        .clientCertificateRejected, .clientCertificateRequired,
    ]

    private let transport: HTTPTransport

    /// - Parameter transport: injectable for tests; defaults to an ephemeral `URLSession` with a 10 s timeout.
    public init(transport: HTTPTransport? = nil) {
        self.transport = transport ?? Self.urlSessionTransport()
    }

    public func test(serverURL: String, token: String) async -> ServerTestResult {
        guard let url = Self.playlistURL(from: serverURL) else { return .invalidURL }
        var request = URLRequest(url: url, timeoutInterval: Self.timeout)
        request.httpMethod = "GET"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        do {
            let (data, response) = try await transport(request)
            switch response.statusCode {
            case 200:
                return .connected(playlistCount: Self.playlistCount(in: data))
            case 401:
                return .unauthorized
            default:
                return .httpError(status: response.statusCode)
            }
        } catch let error as URLError where Self.tlsErrorCodes.contains(error.code) {
            return .tlsError(error.localizedDescription)
        } catch is CancellationError {
            return .unreachable("abgebrochen")
        } catch {
            return .unreachable(error.localizedDescription)
        }
    }

    static func playlistURL(from input: String) -> URL? {
        apiURL(from: input, path: playlistPath)
    }

    static func apiURL(from input: String, path: String) -> URL? {
        var text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        while text.hasSuffix("/") { text.removeLast() }
        guard let components = URLComponents(string: text),
              let scheme = components.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = components.host, !host.isEmpty else { return nil }
        return URL(string: text + path)
    }

    private static func playlistCount(in data: Data) -> Int {
        struct Body: Decodable { let items: [String] }
        return (try? JSONDecoder().decode(Body.self, from: data))?.items.count ?? 0
    }

    static func urlSessionTransport() -> HTTPTransport {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = timeout
        configuration.timeoutIntervalForResource = timeout
        let session = URLSession(configuration: configuration)
        return { request in
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
            return (data, http)
        }
    }
}
