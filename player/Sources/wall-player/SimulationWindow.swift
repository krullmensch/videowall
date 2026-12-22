import AppKit
import WallPlayerCore

/// The one window of the simulation. Only touched when `simulation` is on, so the NDI path never
/// starts AppKit. Closing hides the window (the Dock icon brings it back), playback goes on.
final class SimulationWindow: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private let window: NSWindow
    private var activity: NSObjectProtocol?

    override init() {
        let application = NSApplication.shared
        application.setActivationPolicy(.regular)
        let size = SimulationLayout.canvasSize
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: size.width / 4, height: size.height / 4),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered, defer: false
        )
        super.init()
        window.title = "Videowand – Simulation (kein NDI)"
        window.isReleasedWhenClosed = false
        window.contentAspectRatio = size
        window.delegate = self
        let view = NSView()
        view.wantsLayer = true
        view.layer?.backgroundColor = NSColor.black.cgColor
        view.layer?.contentsGravity = .resizeAspect
        view.layerContentsRedrawPolicy = .never
        window.contentView = view
        application.delegate = self
        // A hidden or covered window must not let App Nap throttle the frame timer.
        activity = ProcessInfo.processInfo.beginActivity(
            options: [.userInitiatedAllowingIdleSystemSleep, .latencyCritical],
            reason: "Videowand simulation playback"
        )
        window.center()
        window.makeKeyAndOrderFront(nil)
    }

    /// Callable from any thread.
    func show(_ image: CGImage) {
        DispatchQueue.main.async { self.window.contentView?.layer?.contents = image }
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        sender.orderOut(nil)
        return false
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        window.makeKeyAndOrderFront(nil)
        return false
    }

    /// Quit from the Dock takes the same clean path as SIGTERM.
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        kill(getpid(), SIGTERM)
        return .terminateCancel
    }
}
