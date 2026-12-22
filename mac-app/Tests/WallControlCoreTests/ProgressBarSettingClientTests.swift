import XCTest
@testable import WallControlCore

private final class RequestBox: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: [URLRequest] = []
    func add(_ r: URLRequest) { lock.lock(); stored.append(r); lock.unlock() }
    var all: [URLRequest] { lock.lock(); defer { lock.unlock() }; return stored }
}

final class ProgressBarSettingClientTests: XCTestCase {
    private func client(status: Int, body: String, box: RequestBox = RequestBox()) -> ProgressBarSettingClient {
        ProgressBarSettingClient(transport: { request in
            box.add(request)
            return (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: status,
                                                     httpVersion: nil, headerFields: nil)!)
        })
    }

    func testSendsPutWithBearerTokenAndOnlyTheAktivField() async throws {
        let box = RequestBox()
        let result = await client(status: 200, body: #"{"aktiv":false}"#, box: box)
            .setEnabled(false, serverURL: " https://wall.hs.example/base// ", token: "tok+/=")

        XCTAssertEqual(result, .success(false))
        let request = try XCTUnwrap(box.all.first)
        XCTAssertEqual(request.httpMethod, "PUT")
        XCTAssertEqual(request.url?.absoluteString, "https://wall.hs.example/base/api/device/laufzeitbalken")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer tok+/=")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
        XCTAssertEqual(request.timeoutInterval, 10)
        let body = try JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: Bool]
        XCTAssertEqual(body, ["aktiv": false])
    }

    func testFailures() async {
        let url = "https://wall.hs.example"
        let unauthorized = await client(status: 401, body: "{}").setEnabled(true, serverURL: url, token: "t")
        XCTAssertEqual(unauthorized, .failure(.unauthorized))

        let server = await client(status: 500, body: "{}").setEnabled(true, serverURL: url, token: "t")
        XCTAssertEqual(server, .failure(.httpError(status: 500)))

        let garbage = await client(status: 200, body: "<html>").setEnabled(true, serverURL: url, token: "t")
        XCTAssertEqual(garbage, .failure(.invalidResponse))

        let timedOut = ProgressBarSettingClient(transport: { _ in throw URLError(.timedOut) })
        let timeout = await timedOut.setEnabled(true, serverURL: url, token: "t")
        guard case .failure(.unreachable) = timeout else { return XCTFail("expected unreachable, got \(timeout)") }

        let box = RequestBox()
        let invalid = await client(status: 200, body: "{}", box: box).setEnabled(true, serverURL: "", token: "t")
        XCTAssertEqual(invalid, .failure(.invalidURL))
        XCTAssertTrue(box.all.isEmpty)
    }

    func testSwitchShowsRequestedValueUntilConfirmed() {
        var state = ProgressBarSwitchState()
        XCTAssertTrue(state.isOn(reported: true))

        state.begin(false)
        XCTAssertTrue(state.isSending)
        XCTAssertFalse(state.isOn(reported: true))

        state.succeed()
        XCTAssertFalse(state.isSending)
        state.reconcile(reported: true)
        XCTAssertFalse(state.isOn(reported: true), "old snapshot must not flip the switch back")

        state.reconcile(reported: false)
        XCTAssertTrue(state.isOn(reported: true), "after confirmation the snapshot wins again")
    }

    func testSwitchRevertsOnFailureAndOnTimeout() {
        XCTAssertEqual(ProgressBarSwitchState.confirmationTimeout, 20)
        var state = ProgressBarSwitchState()
        state.begin(false)
        state.fail("Server nicht erreichbar")
        XCTAssertTrue(state.isOn(reported: true))
        XCTAssertFalse(state.isSending)
        XCTAssertEqual(state.errorMessage, "Server nicht erreichbar")

        state.begin(false)
        XCTAssertNil(state.errorMessage)
        state.succeed()
        state.expire()
        XCTAssertTrue(state.isOn(reported: true))
    }
}
