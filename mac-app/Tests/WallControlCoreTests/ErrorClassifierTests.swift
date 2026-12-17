import XCTest
@testable import WallControlCore

final class ErrorClassifierTests: XCTestCase {
    private func classify(_ lines: [String], exit: Int32? = 1, step: String = "step") -> ActionableError {
        ErrorClassifier.classify(stepID: step, exitCode: exit, lines: lines)
    }

    func testBrewMissing() {
        let e = classify(["zsh: command not found: brew"])
        XCTAssertTrue(e.title.contains("Homebrew"))
        XCTAssertTrue(e.suggestedFix.contains("brew.sh"))
        XCTAssertEqual(e.relevantLines, ["zsh: command not found: brew"])
        XCTAssertTrue(e.canRetryStep)
    }

    func testNodeBelow20() {
        let e = classify(["found node v18.19.0 at /usr/local/bin/node", "pnpm: something"])
        XCTAssertTrue(e.title.contains("Node"))
        XCTAssertTrue(e.reason.contains("20"))
        XCTAssertEqual(e.relevantLines.first, "found node v18.19.0 at /usr/local/bin/node")
    }

    func testNode20IsNotFlagged() {
        let e = classify(["node v20.11.1 ok", "node_modules/foo@1.2.3 installed"])
        XCTAssertFalse(e.title.contains("Node"))
    }

    func testNodePackageNamesDoNotTriggerNodeTooOld() {
        let sharp = classify(["gyp info using node-gyp@9.4.1", "Error: Could not load the \"sharp\" module using the darwin-arm64 runtime"])
        XCTAssertTrue(sharp.title.contains("sharp"))
        let net = classify(["+ node-fetch 2.7.0", "node-addon-api 7.1.0", "getaddrinfo ENOTFOUND registry.npmjs.org"])
        XCTAssertTrue(net.title.lowercased().contains("netz"))
    }

    func testPnpmNetworkOffline() {
        let e = classify(["ERR_PNPM_META_FETCH_FAIL GET https://registry.npmjs.org/x: getaddrinfo ENOTFOUND registry.npmjs.org"])
        XCTAssertTrue(e.title.lowercased().contains("netz"))
        XCTAssertTrue(e.canRetryStep)
    }

    func testSharpNativeModule() {
        let e = classify(["Error: Could not load the \"sharp\" module using the darwin-x64 runtime"])
        XCTAssertTrue(e.title.contains("sharp"))
        XCTAssertTrue(e.suggestedFix.contains("pnpm"))
    }

    func testSwiftBuildError() {
        let e = classify(["Compiling WallPlayerCore", "/repo/player/Sources/X.swift:12:5: error: cannot find 'foo' in scope", "error: fatalError"])
        XCTAssertTrue(e.title.contains("Swift"))
        XCTAssertEqual(e.relevantLines.first, "/repo/player/Sources/X.swift:12:5: error: cannot find 'foo' in scope")
    }

    func testLaunchctlBootstrap() {
        let e = classify(["Bootstrap failed: 5: Input/output error"])
        XCTAssertTrue(e.title.contains("launchctl"))
    }

    func testHTTP401() {
        let e = classify(["HTTP 401 Unauthorized"], step: "server-test")
        XCTAssertTrue(e.title.contains("401"))
        XCTAssertTrue(e.suggestedFix.lowercased().contains("token"))
    }

    func testTLSError() {
        let e = classify(["curl: (60) SSL certificate problem: unable to get local issuer certificate"])
        XCTAssertTrue(e.title.contains("TLS"))
    }

    func testFallbackMentionsExitCodeAndLastLines() {
        let e = classify((1...20).map { "line \($0)" }, exit: 42, step: "build")
        XCTAssertTrue(e.reason.contains("42"))
        XCTAssertTrue(e.title.contains("build"))
        XCTAssertEqual(e.relevantLines.last, "line 20")
        XCTAssertLessThanOrEqual(e.relevantLines.count, 8)
        XCTAssertTrue(e.canRetryStep)
    }

    func testFallbackWithoutExitCodeAndNoLines() {
        let e = classify([], exit: nil)
        XCTAssertFalse(e.reason.isEmpty)
        XCTAssertTrue(e.relevantLines.isEmpty)
    }
}
