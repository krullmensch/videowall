import AppKit
import Observation
import SwiftUI
import WallControlCore

/// AppKit side of the GUI: application delegate, the main window (hosted SwiftUI), the menu bar traffic light
/// (`NSStatusItem` + `NSPopover`) and the `.regular` ↔ `.accessory` switch between window and menu bar mode.
///
/// The main window is owned here rather than by a SwiftUI `WindowGroup`, so `--menubar` starts without any
/// window and closing can be intercepted reliably. Its content comes from `VideowandGUIApp.makeRootView`.
@MainActor
final class MenuBarController: NSObject, NSApplicationDelegate, NSWindowDelegate, NSPopoverDelegate {
    let appState: AppState

    private var statusItem: NSStatusItem?
    private let popover = NSPopover()
    private var mainWindow: NSWindow?
    private var shownHealth: OverallHealth?
    private var terminateAfterClose = false

    override init() {
        appState = AppState(repoPathOverride: LaunchConfiguration.repoPathOverride)
        super.init()
    }

    // MARK: - NSApplicationDelegate

    func applicationWillFinishLaunching(_ notification: Notification) {
        // Decide before the Dock icon appears: no flash of a Dock icon for the login autostart.
        NSApp.setActivationPolicy(LaunchConfiguration.startInMenuBar ? .accessory : .regular)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        setUpStatusItem()
        setUpPopover()
        appState.start()
        observeHealth()
        if LaunchConfiguration.startInMenuBar {
            updateForegroundState()
        } else {
            openMainWindow()
        }
    }

    /// Closing the last window never quits by itself; `windowShouldClose` decides (menu bar or quit).
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    /// Dock icon / Finder double-click while running: bring the window back.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        openMainWindow()
        return false
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard appState.isInstalling else { return .terminateNow }
        let alert = NSAlert()
        alert.messageText = "Installation läuft noch"
        alert.informativeText = "Beim Beenden wird der laufende Schritt abgebrochen. Player & Worker laufen weiter."
        alert.alertStyle = .warning
        alert.addButton(withTitle: "Weiter installieren")
        alert.addButton(withTitle: "Trotzdem beenden")
        return alert.runModal() == .alertSecondButtonReturn ? .terminateNow : .terminateCancel
    }

    func applicationWillTerminate(_ notification: Notification) {
        appState.shutdown()
    }

    // MARK: - Window ↔ menu bar

    /// Shows the dock icon and the main window (created on first use), optionally on a tab or with the settings.
    func openMainWindow(tab: MainTab? = nil, openSettings: Bool = false) {
        if let tab {
            appState.closeSheets()
            appState.selectedTab = tab
        }
        if openSettings { appState.openSettings() }
        if popover.isShown { popover.performClose(nil) }
        NSApp.setActivationPolicy(.regular)
        let window = mainWindow ?? makeMainWindow()
        mainWindow = window
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate()
        updateForegroundState()
    }

    /// Hides the window and the Dock icon; only the status item stays.
    func moveToMenuBar() {
        appState.closeSheets()
        if let window = mainWindow, let sheet = window.attachedSheet { window.endSheet(sheet) }
        mainWindow?.orderOut(nil)
        NSApp.setActivationPolicy(.accessory)
        updateForegroundState()
    }

    /// Quits only the control app; the `wall-player` / `wall-worker` LaunchAgents keep running.
    func quitApp() {
        if popover.isShown { popover.performClose(nil) }
        AppRelauncher.terminate()
    }

    /// Starts the freshly built bundle and quits this instance (refused while an installation runs).
    func relaunchUpdatedApp() {
        guard !appState.isInstalling else {
            appState.notice = AppNotice(kind: .warning, title: "Neustart nicht möglich",
                                        message: "Während der Installation kann die App nicht neu gestartet werden. Bitte warten, bis die Installation abgeschlossen ist.")
            return
        }
        appState.relaunchUpdatedApp()
    }

    // MARK: - NSWindowDelegate

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        guard sender === mainWindow else { return true }
        if appState.closeWindowMovesToMenuBar {
            moveToMenuBar()
            return false
        }
        terminateAfterClose = true
        return true
    }

    func windowWillClose(_ notification: Notification) {
        guard (notification.object as? NSWindow) === mainWindow else { return }
        updateForegroundState(windowClosing: true)
        if terminateAfterClose {
            terminateAfterClose = false
            DispatchQueue.main.async { NSApp.terminate(nil) }
        }
    }

    func windowDidMiniaturize(_ notification: Notification) { updateForegroundState() }
    func windowDidDeminiaturize(_ notification: Notification) { updateForegroundState() }
    func windowDidChangeOcclusionState(_ notification: Notification) { updateForegroundState() }

    // MARK: - NSPopoverDelegate

    func popoverDidShow(_ notification: Notification) { updateForegroundState() }
    func popoverDidClose(_ notification: Notification) { updateForegroundState() }

    // MARK: - Status item & popover

    private func setUpStatusItem() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let button = item.button {
            button.target = self
            button.action = #selector(togglePopover(_:))
            button.toolTip = "Videowand"
            button.setAccessibilityLabel("Videowand Status")
        }
        statusItem = item
        updateStatusIcon()
    }

    private func setUpPopover() {
        popover.behavior = .transient
        popover.animates = true
        popover.delegate = self
        popover.appearance = NSAppearance(named: .darkAqua)
        let hosting = NSHostingController(rootView: MenuBarPopoverView(appState: appState, menuBar: self))
        hosting.sizingOptions = [.preferredContentSize]
        popover.contentViewController = hosting
    }

    @objc private func togglePopover(_ sender: Any?) {
        if popover.isShown {
            popover.performClose(sender)
            return
        }
        guard let button = statusItem?.button else { return }
        popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
        // An accessory app must become active, or the transient popover never closes on outside clicks.
        NSApp.activate()
        popover.contentViewController?.view.window?.makeKey()
    }

    /// Redraws the icon whenever the traffic-light colour changes.
    private func observeHealth() {
        withObservationTracking {
            _ = appState.menuBarHealth
        } onChange: { [weak self] in
            Task { @MainActor [weak self] in
                self?.updateStatusIcon()
                self?.observeHealth()
            }
        }
    }

    private func updateStatusIcon() {
        let health = appState.menuBarHealth
        guard let button = statusItem?.button, health != shownHealth else { return }
        shownHealth = health
        button.image = StatusIconRenderer.image(health: health)
        button.toolTip = "Videowand – \(appState.snapshot.statusSummary)"
    }

    // MARK: - Main window

    private func makeMainWindow() -> NSWindow {
        let hosting = NSHostingController(rootView: VideowandGUIApp.makeRootView(appState: appState, menuBar: self))
        hosting.sizingOptions = [.minSize]
        let window = NSWindow(contentViewController: hosting)
        window.title = "Videowand Mac-Kontrolle"
        window.styleMask = [.titled, .closable, .miniaturizable, .resizable]
        window.appearance = NSAppearance(named: .darkAqua)
        window.isReleasedWhenClosed = false
        window.tabbingMode = .disallowed
        window.delegate = self
        window.setContentSize(NSSize(width: 1040, height: 800))
        window.center()
        window.setFrameAutosaveName("VideowandMainWindow")
        return window
    }

    /// Fast polling (and the preview image) only while someone can actually look at the status.
    private func updateForegroundState(windowClosing: Bool = false) {
        var windowVisible = false
        if let window = mainWindow, !windowClosing {
            windowVisible = window.isVisible && !window.isMiniaturized && window.occlusionState.contains(.visible)
        }
        appState.setForegroundActive(windowVisible || popover.isShown)
    }
}

// MARK: - Relaunch

/// Restarts the control app after an update rebuilt `~/Applications/Videowand.app`.
@MainActor
enum AppRelauncher {
    /// Spawns `/bin/sh -c 'sleep 0.5; open -n "$1"' _ <bundle>` (path as positional argument, never interpolated
    /// into the script) and terminates this instance. `inMenuBar` preserves `--menubar` mode for the new instance.
    /// Returns an error message when the helper could not start.
    static func relaunch(fallbackBundleURL: URL, inMenuBar: Bool) -> String? {
        let running = Bundle.main.bundleURL
        let target = running.pathExtension == "app" ? running : fallbackBundleURL
        guard FileManager.default.fileExists(atPath: target.path) else {
            return "\(target.path) wurde nicht gefunden."
        }
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/sh")
        let script = inMenuBar ? "sleep 0.5; open -n \"$1\" --args --menubar" : "sleep 0.5; open -n \"$1\""
        process.arguments = ["-c", script, "_", target.path]
        do {
            try process.run()
        } catch {
            return "Hilfsprozess konnte nicht gestartet werden: \(error.localizedDescription)"
        }
        terminate()
        return nil
    }

    /// An open settings or installer sheet must not block quitting from a button.
    static func terminate() {
        NSApp.windows.forEach { $0.preventsApplicationTerminationWhenModal = false }
        NSApp.terminate(nil)
    }
}

// MARK: - Status icon

/// Draws the menu bar icon with Core Graphics: three portrait monitor outlines (in the menu bar's label colour,
/// so it reads on light and dark menu bars) plus a coloured status badge. Not a template image, because a
/// template would turn the badge monochrome.
enum StatusIconRenderer {
    static let size = NSSize(width: 20, height: 18)

    @MainActor
    static func image(health: OverallHealth) -> NSImage {
        let image = NSImage(size: size, flipped: false) { rect in
            draw(in: rect, health: health)
            return true
        }
        image.isTemplate = false
        image.accessibilityDescription = "Videowand: \(health.rawValue)"
        return image
    }

    nonisolated private static func draw(in rect: NSRect, health: OverallHealth) -> Void {
        guard let ctx = NSGraphicsContext.current?.cgContext else { return }
        let foreground = NSColor.labelColor.cgColor

        // Three portrait screens side by side.
        let barWidth: CGFloat = 4.6
        let gap: CGFloat = 1.6
        let barHeight: CGFloat = 12
        let originY: CGFloat = 3.5
        let totalWidth = barWidth * 3 + gap * 2
        var x = (rect.width - totalWidth) / 2 - 1.5
        ctx.setStrokeColor(foreground)
        ctx.setLineWidth(1.2)
        for _ in 0..<3 {
            let bar = CGRect(x: x, y: originY, width: barWidth, height: barHeight).insetBy(dx: 0.6, dy: 0.6)
            ctx.addPath(CGPath(roundedRect: bar, cornerWidth: 1, cornerHeight: 1, transform: nil))
            ctx.strokePath()
            x += barWidth + gap
        }

        // Badge bottom-right, with a punched-out ring so it stays separate from the outlines.
        let badgeDiameter: CGFloat = 7.5
        let badge = CGRect(x: rect.width - badgeDiameter - 0.5, y: 0.5, width: badgeDiameter, height: badgeDiameter)
        ctx.saveGState()
        ctx.setBlendMode(.clear)
        ctx.fillEllipse(in: badge.insetBy(dx: -1.2, dy: -1.2))
        ctx.restoreGState()
        ctx.setFillColor(badgeColor(health))
        ctx.fillEllipse(in: badge)
    }

    nonisolated private static func badgeColor(_ health: OverallHealth) -> CGColor {
        switch health {
        case .healthy: return NSColor.systemGreen.cgColor
        case .warning: return NSColor.systemOrange.cgColor
        case .error: return NSColor.systemRed.cgColor
        }
    }
}
