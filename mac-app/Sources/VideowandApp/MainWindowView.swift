import AppKit
import SwiftUI
import WallControlCore

/// Root of the main window: header bar with the view switch, restart / notice banners, one content area, and the
/// settings and installer sheets.
///
/// The window is an AppKit `NSWindow` + `NSHostingController` owned by `MenuBarController`, so the header bar is
/// part of the content (instead of a SwiftUI `.toolbar`, which is not bridged into a hand-built `NSWindow`).
struct MainWindowView: View {
    @Bindable var appState: AppState
    let menuBar: MenuBarController

    var body: some View {
        VStack(spacing: 0) {
            headerBar
            Divider().overlay(StudioStyle.border)
            banners
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(StudioStyle.background)
        .frame(minWidth: 820, minHeight: 640)
        .preferredColorScheme(.dark)
        .sheet(isPresented: $appState.showSettingsSheet) {
            sheet(title: "Einstellungen", closeTitle: "Fertig", isPresented: $appState.showSettingsSheet) {
                SettingsView(appState: appState)
            }
            .frame(minWidth: 640, idealWidth: 700, minHeight: 560, idealHeight: 640)
        }
        .sheet(isPresented: $appState.showInstallerSheet) {
            sheet(title: "Installation / Update", closeTitle: "Schließen", isPresented: $appState.showInstallerSheet) {
                InstallerView(appState: appState, isInitialSetup: false)
            }
            .frame(minWidth: 680, idealWidth: 740, minHeight: 560, idealHeight: 660)
        }
    }

    private func sheet<Content: View>(title: String, closeTitle: String, isPresented: Binding<Bool>,
                                      @ViewBuilder content: () -> Content) -> some View {
        VStack(spacing: 0) {
            HStack {
                Text(title).font(.title3.weight(.semibold))
                Spacer()
                Button(closeTitle) { isPresented.wrappedValue = false }
                    .keyboardShortcut(.cancelAction)
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
            .background(StudioStyle.headerBackground)
            Divider().overlay(StudioStyle.border)
            banners // the window's own banners are hidden behind the sheet
            content()
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(StudioStyle.background)
        .preferredColorScheme(.dark)
    }

    // MARK: Header

    private var headerBar: some View {
        ZStack {
            HStack(spacing: 10) {
                StatusDot(color: appState.menuBarHealth.color, size: 10)
                    .help(appState.snapshot.statusSummary)
                Text("Videowand").font(.headline)
                Spacer(minLength: 12)
                if !showsFirstRunInstaller { updateButton }
                settingsButton
                Button {
                    menuBar.moveToMenuBar()
                } label: {
                    Label("In Menubar", systemImage: "menubar.arrow.up.rectangle")
                }
                .help("Fenster schließen, Status bleibt in der Menüleiste (⌘M)")
            }
            if !showsFirstRunInstaller { tabPicker }
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 12)
        .background(StudioStyle.headerBackground)
    }

    /// The first-run installer has no view switch; the logs opened from it do, to get back.
    private var showsFirstRunInstaller: Bool { appState.isInitialSetup && appState.selectedTab == .overview }

    private var tabPicker: some View {
        let errors = appState.compactLogs.filter { $0.level == .error }.count
        return Picker("Ansicht", selection: $appState.selectedTab) {
            ForEach(MainTab.allCases) { tab in
                Text(tab == .logs && errors > 0 ? "\(tab.title) (\(errors))" : tab.title).tag(tab)
            }
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        .fixedSize()
    }

    private var updateButton: some View {
        Button {
            appState.showInstallerSheet = true
        } label: {
            HStack(spacing: 5) {
                if appState.isInstalling {
                    ProgressView().controlSize(.small).tint(.orange)
                } else if appState.appRestartRecommended {
                    StatusDot(color: .orange, size: 6)
                }
                Text("Update")
            }
        }
        .help("Installation / Update")
    }

    private var settingsButton: some View {
        Button {
            appState.openSettings()
        } label: {
            HStack(spacing: 4) {
                Image(systemName: "gearshape")
                if appState.hasUnsavedConfiguration || appState.settingsNeedServiceRestart {
                    StatusDot(color: .orange, size: 6)
                }
            }
        }
        .help("Einstellungen (⌘,)")
        .accessibilityLabel("Einstellungen")
    }

    // MARK: Banners

    private var banners: some View {
        VStack(spacing: 8) {
            if appState.appRestartRecommended { restartBanner }
            if let notice = appState.notice { NoticeBanner(notice: notice) { appState.dismissNotice() } }
        }
        .padding(.horizontal, 20)
        .padding(.top, appState.appRestartRecommended || appState.notice != nil ? 12 : 0)
        .animation(.easeInOut(duration: 0.2), value: appState.notice)
    }

    private var restartBanner: some View {
        HStack(spacing: 12) {
            Image(systemName: "arrow.triangle.2.circlepath.circle.fill")
                .font(.title2)
                .foregroundStyle(.orange)
            VStack(alignment: .leading, spacing: 2) {
                Text("Neue Version der Kontroll-App installiert").font(.headline)
                Text("Diese Instanz ist veraltet. Ein Neustart lädt die aktualisierte App; Player & Worker laufen weiter.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 8)
            Button("App jetzt neu starten") { menuBar.relaunchUpdatedApp() }
                .disabled(appState.isInstalling)
                .buttonStyle(.borderedProminent)
                .tint(.orange)
        }
        .padding(14)
        .background(RoundedRectangle(cornerRadius: 10).fill(Color.orange.opacity(0.14)))
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Color.orange.opacity(0.45), lineWidth: 1))
    }

    // MARK: Content

    @ViewBuilder
    private var content: some View {
        if showsFirstRunInstaller {
            InstallerView(appState: appState, isInitialSetup: true)
        } else {
            switch appState.selectedTab {
            case .overview: StatusDashboardView(appState: appState)
            case .logs: LogsView(appState: appState)
            }
        }
    }
}

// MARK: - Shared studio styling & components

enum StudioStyle {
    static let background = Color(nsColor: NSColor(calibratedWhite: 0.105, alpha: 1))
    static let headerBackground = Color(nsColor: NSColor(calibratedWhite: 0.13, alpha: 1))
    static let cardBackground = Color.white.opacity(0.035)
    static let insetBackground = Color.black.opacity(0.25)
    static let border = Color.white.opacity(0.10)
    static let cornerRadius: CGFloat = 12
}

/// Global dismissible notice (`AppState.notice`).
struct NoticeBanner: View {
    let notice: AppNotice
    let onDismiss: () -> Void

    private var color: Color {
        switch notice.kind {
        case .error: return .red
        case .warning: return .orange
        case .info: return .accentColor
        }
    }

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: notice.kind == .info ? "info.circle.fill" : "exclamationmark.triangle.fill")
                .foregroundStyle(color)
            VStack(alignment: .leading, spacing: 2) {
                Text(notice.title).font(.callout.weight(.semibold))
                if !notice.message.isEmpty {
                    Text(notice.message)
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 8)
            Button(action: onDismiss) { Image(systemName: "xmark") }
                .buttonStyle(.borderless)
                .help("Hinweis schließen")
        }
        .padding(12)
        .background(RoundedRectangle(cornerRadius: 10).fill(color.opacity(0.12)))
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(color.opacity(0.35), lineWidth: 1))
        .transition(.move(edge: .top).combined(with: .opacity))
    }
}

/// Monospaced shell command with a copy button (brief „Kopiert“ feedback).
struct CopyableCommand: View {
    let command: String
    @State private var copied = false

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            Text(command)
                .font(.system(.caption, design: .monospaced))
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
            Button {
                let pasteboard = NSPasteboard.general
                pasteboard.clearContents()
                pasteboard.setString(command, forType: .string)
                copied = true
                Task {
                    try? await Task.sleep(nanoseconds: 1_500_000_000)
                    copied = false
                }
            } label: {
                Label(copied ? "Kopiert" : "Kopieren", systemImage: copied ? "checkmark" : "doc.on.doc")
            }
            .controlSize(.small)
        }
        .padding(10)
        .background(RoundedRectangle(cornerRadius: 8).fill(StudioStyle.insetBackground))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(StudioStyle.border, lineWidth: 1))
    }
}

/// Device-token field: masked by default, eye button reveals it. The value is never logged.
struct SecretTokenField: View {
    let title: String
    @Binding var text: String
    @State private var revealed = false

    var body: some View {
        HStack(spacing: 6) {
            Group {
                if revealed {
                    TextField(title, text: $text)
                } else {
                    SecureField(title, text: $text)
                }
            }
            .textFieldStyle(.roundedBorder)
            .font(.system(.body, design: .monospaced))
            Button {
                revealed.toggle()
            } label: {
                Image(systemName: revealed ? "eye.slash" : "eye")
            }
            .buttonStyle(.borderless)
            .help(revealed ? "Token verbergen" : "Token anzeigen")
        }
    }
}

/// Result line of a connection test (spinner / success / failure).
struct ConnectionTestStatus: View {
    let isTesting: Bool
    let result: ServerTestResult?

    var body: some View {
        if isTesting {
            HStack(spacing: 6) {
                ProgressView().controlSize(.small)
                Text("Verbindung wird getestet …").font(.callout).foregroundStyle(.secondary)
            }
        } else if let result {
            Label(result.displayText, systemImage: result.isSuccess ? "checkmark.circle.fill" : "xmark.octagon.fill")
                .font(.callout)
                .foregroundStyle(result.isSuccess ? Color.green : Color.red)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

enum StudioFormat {
    /// `mm:ss` or `h:mm:ss`.
    static func clock(_ seconds: Double) -> String {
        guard seconds.isFinite, seconds >= 0 else { return "–" }
        let total = Int(seconds.rounded(.down))
        let h = total / 3600, m = (total % 3600) / 60, s = total % 60
        return h > 0 ? String(format: "%d:%02d:%02d", h, m, s) : String(format: "%02d:%02d", m, s)
    }

    /// Step durations: `0.8 s`, `14.5 s`, `2:05 min`.
    static func duration(_ seconds: TimeInterval) -> String {
        guard seconds.isFinite, seconds >= 0 else { return "–" }
        if seconds < 60 { return String(format: "%.1f s", seconds) }
        let total = Int(seconds.rounded())
        return String(format: "%d:%02d min", total / 60, total % 60)
    }

    /// `vor 3 s`, `vor 2 min`, `vor 1 h`.
    static func age(since date: Date?, now: Date) -> String {
        guard let date else { return "nie" }
        let seconds = max(0, Int(now.timeIntervalSince(date)))
        if seconds < 60 { return "vor \(seconds) s" }
        if seconds < 3600 { return "vor \(seconds / 60) min" }
        return "vor \(seconds / 3600) h"
    }

    static func bytes(_ value: UInt64) -> String {
        ByteCountFormatter.string(fromByteCount: Int64(clamping: value), countStyle: .file)
    }

    static func count(_ value: Int) -> String {
        value.formatted(.number)
    }
}
