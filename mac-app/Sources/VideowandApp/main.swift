import Foundation
import SwiftUI
import WallControlCore

// Entry point. The command line is parsed BEFORE any AppKit/SwiftUI type is touched, so `--help` and `--cli`
// never initialise NSApplication (they must work over SSH without a window server session).

/// Removes arguments macOS itself injects into GUI launches (LaunchServices `-psn_…`, UserDefaults overrides such
/// as `-NSDocumentRevisionsDebugMode YES` or `-AppleLanguages (de)`), which the strict parser would reject.
enum LaunchArgumentFilter {
    static func filter(_ args: [String]) -> [String] {
        // Explicit terminal use: keep everything so typos are reported, not silently dropped.
        if args.contains(where: { $0 == "--cli" || $0 == "-h" || $0 == "--help" }) { return args }
        var result: [String] = []
        var index = 0
        while index < args.count {
            let arg = args[index]
            index += 1
            if arg.hasPrefix("-psn_") { continue }
            if arg.hasPrefix("-NS") || arg.hasPrefix("-Apple") {
                if index < args.count, !args[index].hasPrefix("-") { index += 1 } // its value
                continue
            }
            result.append(arg)
        }
        return result
    }
}

/// Exit code hand-over from the detached CLI task to the (blocked) main thread.
private final class ExitCodeBox: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: Int32 = 1
    var value: Int32 {
        get { lock.lock(); defer { lock.unlock() }; return stored }
        set { lock.lock(); stored = newValue; lock.unlock() }
    }
}

private func writeStandardError(_ text: String) {
    FileHandle.standardError.write(Data(text.utf8))
}

private func runCommandLine(_ options: CLIOptions) -> Never {
    let paths = ControlPaths.live(binDirectory: options.binDir.map { URL(fileURLWithPath: $0, isDirectory: true) })
    let runner = LiveProcessRunner()
    let logEngine = LogEngine(installerLogURL: paths.installerLogURL)
    let configStore = ConfigStore(paths: paths)
    let serviceManager = ServiceManager(paths: paths, runner: runner)
    let tester = ServerConnectionTester()
    let checker = PrerequisiteChecker(processRunner: runner)
    let pipeline = InstallerPipeline(paths: paths, processRunner: runner, logEngine: logEngine,
                                     configStore: configStore, serviceManager: serviceManager,
                                     connectionTester: tester, prerequisiteChecker: checker)
    let cli = CLIRunner(paths: paths, pipeline: pipeline, checker: checker, configStore: configStore,
                        logEngine: logEngine, console: LiveConsoleIO())

    // Detached: top-level code is main-actor isolated, and the main thread is about to block on the semaphore.
    let box = ExitCodeBox()
    let done = DispatchSemaphore(value: 0)
    Task.detached {
        box.value = await cli.run(options: options)
        done.signal()
    }
    done.wait()
    exit(box.value)
}

let launchArguments = LaunchArgumentFilter.filter(Array(CommandLine.arguments.dropFirst()))
let launchOptions: CLIOptions
do {
    launchOptions = try CLIArgumentsParser.parse(launchArguments, environment: ProcessInfo.processInfo.environment)
} catch {
    writeStandardError("Fehler: \(error.localizedDescription)\n\n\(CLIArgumentsParser.usageText)\n")
    exit(CLIRunner.exitUsage)
}

switch launchOptions.mode {
case .help:
    print(CLIArgumentsParser.usageText)
    exit(0)
case .cli:
    runCommandLine(launchOptions)
case .gui, .menubar:
    // Top-level code runs on the main thread; its isolation differs between concurrency checking modes.
    let options = launchOptions
    MainActor.assumeIsolated {
        LaunchConfiguration.startInMenuBar = options.mode == .menubar
        LaunchConfiguration.repoPathOverride = options.repoPath
        VideowandGUIApp.main()
    }
}

// MARK: - SwiftUI app (no `@main`: this file is the entry point)

/// The window and status item are managed by `MenuBarController` (AppKit); this scene only adds menu commands.
struct VideowandGUIApp: App {
    @NSApplicationDelegateAdaptor(MenuBarController.self) private var menuBar

    /// Content of the main window. Task 8 swaps the placeholder for `MainWindowView(appState:menuBar:)`.
    @MainActor
    static func makeRootView(appState: AppState, menuBar: MenuBarController) -> AnyView {
        AnyView(PlaceholderMainView(appState: appState, menuBar: menuBar))
    }

    var body: some Scene {
        // A scene is required; the real window lives in `MenuBarController`. "Einstellungen …" opens that tab.
        Settings { EmptyView() }
            .commands {
                CommandGroup(replacing: .appSettings) {
                    Button("Einstellungen …") { menuBar.openMainWindow(tab: .settings) }
                        .keyboardShortcut(",", modifiers: .command)
                }
                CommandGroup(replacing: .newItem) {}
                CommandGroup(replacing: .windowSize) {
                    Button("In Menubar") { menuBar.moveToMenuBar() }
                        .keyboardShortcut("m", modifiers: .command)
                }
            }
    }
}

/// Minimal stand-in until the real main window views arrive (Task 8).
private struct PlaceholderMainView: View {
    let appState: AppState
    let menuBar: MenuBarController

    var body: some View {
        VStack(spacing: 16) {
            HStack(spacing: 10) {
                StatusDot(color: appState.menuBarHealth.color, size: 12)
                Text(appState.menuBarHealth.headline).font(.title2.weight(.semibold))
            }
            Text(appState.snapshot.statusSummary).foregroundStyle(.secondary)
            Text("Bereich: \(appState.selectedTab.title)").font(.caption).foregroundStyle(.tertiary)
            Button("In Menubar") { menuBar.moveToMenuBar() }
        }
        .padding(40)
        .frame(minWidth: 860, minHeight: 560)
        .preferredColorScheme(.dark)
    }
}
