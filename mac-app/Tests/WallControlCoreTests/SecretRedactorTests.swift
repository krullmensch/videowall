import XCTest
@testable import WallControlCore

final class SecretRedactorTests: XCTestCase {
    func testRedactsKnownTokenWithBase64SpecialChars() {
        let redactor = SecretRedactor(secrets: ["abc+def/123=="])
        let out = redactor.redact("token abc+def/123== and again abc+def/123==.")
        XCTAssertEqual(out, "token ***REDACTED*** and again ***REDACTED***.")
    }

    func testAddingSecretAndIgnoringEmptySecrets() {
        let redactor = SecretRedactor(secrets: [""]).adding(secret: "s3cr3t+/=").adding(secret: "")
        XCTAssertEqual(redactor.redact("a  b s3cr3t+/= c"), "a  b ***REDACTED*** c")
        XCTAssertEqual(redactor.redact("nothing to hide"), "nothing to hide")
    }

    func testLongerSecretWinsOverItsPrefix() {
        let redactor = SecretRedactor(secrets: ["abc", "abcdef"])
        XCTAssertEqual(redactor.redact("x abcdef y"), "x ***REDACTED*** y")
    }

    func testRedactsBearerAndCliFlagAndEnvAssignments() {
        let redactor = SecretRedactor()
        XCTAssertEqual(redactor.redact("Authorization: Bearer xyz"), "Authorization: Bearer ***REDACTED***")
        XCTAssertEqual(redactor.redact("authorization: bearer a.b-c_d=="), "authorization: bearer ***REDACTED***")
        XCTAssertEqual(redactor.redact("wall-worker --device-token tok --verbose"),
                       "wall-worker --device-token ***REDACTED*** --verbose")
        XCTAssertEqual(redactor.redact("wall-worker --device-token=tok --verbose"),
                       "wall-worker --device-token=***REDACTED*** --verbose")
        XCTAssertEqual(redactor.redact("WALL_DEVICE_TOKEN=tok"), "WALL_DEVICE_TOKEN=***REDACTED***")
        XCTAssertEqual(redactor.redact("export WALL_DEVICE_TOKEN='tok with space' && run"),
                       "export WALL_DEVICE_TOKEN=***REDACTED*** && run")
        XCTAssertEqual(redactor.redact(#"{"Authorization": "Bearer xyz"}"#), #"{"Authorization": "Bearer ***REDACTED***"}"#)
    }

    func testRedactionIsIdempotent() {
        let redactor = SecretRedactor(secrets: ["tok"])
        let once = redactor.redact("--device-token=tok WALL_DEVICE_TOKEN=tok Bearer tok")
        XCTAssertEqual(redactor.redact(once), once)
        XCTAssertFalse(once.contains("tok "))
    }
}
