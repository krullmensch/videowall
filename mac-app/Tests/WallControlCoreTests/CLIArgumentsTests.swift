import XCTest
@testable import WallControlCore

final class CLIArgumentsTests: XCTestCase {
    func testParsesAllSpecFlagsAndEnvFallbacks() throws {
        let all = try CLIArgumentsParser.parse(
            ["--cli", "--server-url", "https://wall.example.de", "--device-token=flag-token", "--media-dir", "/Volumes/Media",
             "--bin-dir", "/opt/wall/bin", "--repo", "/Users/wall/Videowall", "--skip-connection-test", "--require-ndi",
             "--non-interactive", "--verbose"],
            environment: ["WALL_SERVER_URL": "https://env.example.de", "WALL_DEVICE_TOKEN": "env-token"])
        XCTAssertEqual(all, CLIOptions(
            mode: .cli, serverURL: "https://wall.example.de", deviceToken: "flag-token", mediaDir: "/Volumes/Media",
            binDir: "/opt/wall/bin", repoPath: "/Users/wall/Videowall", skipConnectionTest: true, requireNDI: true,
            nonInteractive: true, verbose: true))

        // Env fills in what flags leave open; empty env values count as unset.
        let env = try CLIArgumentsParser.parse(
            ["--cli"], environment: ["WALL_SERVER_URL": "https://env.example.de", "WALL_DEVICE_TOKEN": "env-token"])
        XCTAssertEqual(env.serverURL, "https://env.example.de")
        XCTAssertEqual(env.deviceToken, "env-token")
        XCTAssertNil(env.mediaDir)
        XCTAssertFalse(env.skipConnectionTest || env.requireNDI || env.nonInteractive || env.verbose)

        let empty = try CLIArgumentsParser.parse(["--cli"], environment: ["WALL_SERVER_URL": "", "WALL_DEVICE_TOKEN": "  "])
        XCTAssertNil(empty.serverURL)
        XCTAssertNil(empty.deviceToken)
    }

    func testSelectsLaunchMode() throws {
        XCTAssertEqual(try CLIArgumentsParser.parse([], environment: [:]).mode, .gui)
        XCTAssertEqual(try CLIArgumentsParser.parse(["--repo", "/r"], environment: [:]).mode, .gui)
        XCTAssertEqual(try CLIArgumentsParser.parse(["--menubar"], environment: [:]).mode, .menubar)
        XCTAssertEqual(try CLIArgumentsParser.parse(["--cli"], environment: [:]).mode, .cli)
        XCTAssertEqual(try CLIArgumentsParser.parse(["--help"], environment: [:]).mode, .help)
        XCTAssertEqual(try CLIArgumentsParser.parse(["-h", "--cli"], environment: [:]).mode, .help)
        XCTAssertThrowsError(try CLIArgumentsParser.parse(["--cli", "--menubar"], environment: [:])) {
            XCTAssertEqual($0 as? CLIArgumentsError, .conflictingModes)
        }
    }

    func testThrowsUsageErrorOnMissingFlagValueOrUnknownArg() {
        for flag in ["--server-url", "--device-token", "--media-dir", "--bin-dir", "--repo"] {
            XCTAssertThrowsError(try CLIArgumentsParser.parse(["--cli", flag], environment: [:]), flag) {
                XCTAssertEqual($0 as? CLIArgumentsError, .missingValue(flag: flag))
            }
            // A following flag is never swallowed as the value.
            XCTAssertThrowsError(try CLIArgumentsParser.parse(["--cli", flag, "--verbose"], environment: [:]), flag) {
                XCTAssertEqual($0 as? CLIArgumentsError, .missingValue(flag: flag))
            }
            XCTAssertThrowsError(try CLIArgumentsParser.parse(["--cli", "\(flag)="], environment: [:]), flag) {
                XCTAssertEqual($0 as? CLIArgumentsError, .missingValue(flag: flag))
            }
        }
        XCTAssertThrowsError(try CLIArgumentsParser.parse(["--cli", "--bogus"], environment: [:])) {
            XCTAssertEqual($0 as? CLIArgumentsError, .unknownArgument("--bogus"))
        }
        XCTAssertThrowsError(try CLIArgumentsParser.parse(["--cli", "stray"], environment: [:])) {
            XCTAssertEqual($0 as? CLIArgumentsError, .unknownArgument("stray"))
        }
        // Boolean flags take no value.
        XCTAssertThrowsError(try CLIArgumentsParser.parse(["--cli", "--verbose=yes"], environment: [:])) {
            XCTAssertEqual($0 as? CLIArgumentsError, .unknownArgument("--verbose=yes"))
        }
    }

    func testUsageTextDocumentsFlagsAndExitCodes() {
        let usage = CLIArgumentsParser.usageText
        for flag in ["--cli", "--menubar", "--repo", "--server-url", "--device-token", "--media-dir", "--bin-dir",
                     "--skip-connection-test", "--require-ndi", "--non-interactive", "--verbose",
                     "WALL_SERVER_URL", "WALL_DEVICE_TOKEN"] {
            XCTAssertTrue(usage.contains(flag), flag)
        }
        for code in ["0", "1", "2", "64"] { XCTAssertTrue(usage.contains(code), code) }
    }
}
