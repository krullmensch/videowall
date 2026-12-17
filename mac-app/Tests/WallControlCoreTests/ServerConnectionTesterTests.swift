import XCTest
@testable import WallControlCore

private final class RequestBox: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: [URLRequest] = []
    func add(_ r: URLRequest) { lock.lock(); stored.append(r); lock.unlock() }
    var all: [URLRequest] { lock.lock(); defer { lock.unlock() }; return stored }
}

final class ServerConnectionTesterTests: XCTestCase {
    private func response(_ status: Int, url: URL = URL(string: "https://wall.hs.example/api/device/playlist")!) -> HTTPURLResponse {
        HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!
    }

    private func tester(returning status: Int, body: String = "{}") -> ServerConnectionTester {
        ServerConnectionTester(transport: { _ in (Data(body.utf8), HTTPURLResponse(
            url: URL(string: "https://x")!, statusCode: status, httpVersion: nil, headerFields: nil)!) })
    }

    private func tester(throwing error: Error) -> ServerConnectionTester {
        ServerConnectionTester(transport: { _ in throw error })
    }

    func testClassifies200Unauthorized500TlsAndTimeout() async {
        let ok = await tester(returning: 200, body: #"{"items":["a.mp4","b.mp4","c.mp4"],"revision":4}"#)
            .test(serverURL: "https://wall.hs.example", token: "t")
        XCTAssertEqual(ok, .connected(playlistCount: 3))

        let unauthorized = await tester(returning: 401).test(serverURL: "https://wall.hs.example", token: "t")
        XCTAssertEqual(unauthorized, .unauthorized)

        let server = await tester(returning: 500).test(serverURL: "https://wall.hs.example", token: "t")
        XCTAssertEqual(server, .httpError(status: 500))

        let forbidden = await tester(returning: 403).test(serverURL: "https://wall.hs.example", token: "t")
        XCTAssertEqual(forbidden, .httpError(status: 403))

        let tls = await tester(throwing: URLError(.serverCertificateUntrusted))
            .test(serverURL: "https://wall.hs.example", token: "t")
        guard case .tlsError = tls else { return XCTFail("expected tlsError, got \(tls)") }

        let timeout = await tester(throwing: URLError(.timedOut)).test(serverURL: "https://wall.hs.example", token: "t")
        guard case .unreachable = timeout else { return XCTFail("expected unreachable, got \(timeout)") }

        let dns = await tester(throwing: URLError(.cannotFindHost)).test(serverURL: "https://wall.hs.example", token: "t")
        guard case .unreachable = dns else { return XCTFail("expected unreachable, got \(dns)") }
    }

    func test200WithUnparsableBodyStillCountsAsConnected() async {
        let result = await tester(returning: 200, body: "not json").test(serverURL: "https://wall.hs.example", token: "t")
        XCTAssertEqual(result, .connected(playlistCount: 0))
    }

    func testInvalidURLsAreRejectedWithoutNetworkCall() async {
        let box = RequestBox()
        let t = ServerConnectionTester(transport: { req in box.add(req); return (Data(), HTTPURLResponse(
            url: req.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!) })
        for bad in ["", "   ", "wall.hs.example", "ftp://wall.hs.example", "https://", "not a url"] {
            let result = await t.test(serverURL: bad, token: "t")
            XCTAssertEqual(result, .invalidURL, "input: \(bad)")
        }
        XCTAssertTrue(box.all.isEmpty)
    }

    func testRequestShapeUsesBearerTimeoutAndPlaylistPath() async {
        let box = RequestBox()
        let t = ServerConnectionTester(transport: { req in box.add(req); return (Data("{}".utf8), HTTPURLResponse(
            url: req.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!) })
        _ = await t.test(serverURL: "  https://wall.hs.example/base//  ", token: "tok+/=")
        let req = box.all.first
        XCTAssertEqual(req?.url?.absoluteString, "https://wall.hs.example/base/api/device/playlist")
        XCTAssertEqual(req?.httpMethod, "GET")
        XCTAssertEqual(req?.value(forHTTPHeaderField: "Authorization"), "Bearer tok+/=")
        XCTAssertEqual(req?.timeoutInterval, 10)
    }
}
