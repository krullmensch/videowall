import AppKit
import SwiftUI
import WallControlCore

/// Root of the main window: sidebar navigation, header bar with live badges, restart / notice banners.
///
/// The window is an AppKit `NSWindow` + `NSHostingController` owned by `MenuBarController`, so the header bar is
/// part of the content (instead of a SwiftUI `.toolbar`, which is not bridged into a hand-built `NSWindow`).
struct MainWindowView: View {
    @Bindable var appState: AppState
    let menuBar: MenuBarController

    var body: some View {
        NavigationSplitView {
            sidebar
                .navigationSplitViewColumnWidth(min: 200, ideal: 230, max: 280)
        } detail: {
            VStack(spacing: 0) {
                headerBar
                Divider().overlay(StudioStyle.border)
                VStack(spacing: 8) {
                    if appState.appRestartRecommended { restartBanner }
                    if let notice = appState.notice { NoticeBanner(notice: notice) { appState.dismissNotice() } }
                }
                .padding(.horizontal, 20)
                .padding(.top, appState.appRestartRecommended || appState.notice != nil ? 12 : 0)
                .animation(.easeInOut(duration: 0.2), value: appState.notice)
                content
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .background(StudioStyle.background)
        }
        .frame(minWidth: 860, minHeight: 560)
        .preferredColorScheme(.dark)
    }

    // MARK: Sidebar

    private var sidebar: some View {
        List(selection: Binding<SidebarTab?>(
            get: { appState.selectedTab },
            set: { if let tab = $0 { appState.selectedTab = tab } }
        )) {
            Section("Videowand") {
                ForEach(SidebarTab.allCases) { tab in
                    sidebarRow(tab).tag(tab)
                }
            }
        }
        .listStyle(.sidebar)
        .safeAreaInset(edge: .bottom) { sidebarFooter }
    }

    private func sidebarRow(_ tab: SidebarTab) -> some View {
        HStack(spacing: 8) {
            Label(tab.title, systemImage: tab.systemImage)
            Spacer(minLength: 4)
            sidebarIndicator(tab)
        }
    }

    @ViewBuilder
    private func sidebarIndicator(_ tab: SidebarTab) -> some View {
        switch tab {
        case .status:
            StatusDot(color: appState.menuBarHealth.color)
        case .installer:
            if appState.isInstalling {
                let done = appState.steps.filter { $0.state == .succeeded || $0.state == .warning || $0.state == .skipped }.count
                Text("\(done)/\(appState.steps.count)")
                    .font(.caption2.weight(.semibold))
                    .monospacedDigit()
                    .foregroundStyle(.orange)
            } else if appState.steps.contains(where: { $0.state == .failed }) {
                Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.red)
            } else if appState.appRestartRecommended {
                Image(systemName: "arrow.clockwise.circle.fill").foregroundStyle(.orange)
            }
        case .logs:
            let errors = appState.compactLogs.filter { $0.level == .error }.count
            if errors > 0 {
                Text("\(errors)")
                    .font(.caption2.weight(.bold))
                    .monospacedDigit()
                    .padding(.horizontal, 6)
                    .padding(.vertical, 1)
                    .background(Capsule().fill(Color.red.opacity(0.25)))
            }
        case .settings:
            if appState.hasUnsavedConfiguration || appState.settingsNeedServiceRestart {
                StatusDot(color: .orange, size: 6)
            }
        }
    }

    private var sidebarFooter: some View {
        HStack(spacing: 8) {
            StatusDot(color: appState.menuBarHealth.color, size: 9)
            VStack(alignment: .leading, spacing: 1) {
                Text(appState.isInstalling ? "Installation läuft …" : appState.menuBarHealth.headline)
                    .font(.caption.weight(.semibold))
                Text(appState.snapshot.statusSummary)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
            Spacer(minLength: 0)
        }
        .padding(12)
    }

    // MARK: Header

    private var headerBar: some View {
        let snapshot = appState.snapshot
        let sink = snapshot.sinkBadge
        let worker = snapshot.workerService.runState
        return HStack(spacing: 10) {
            Label(appState.selectedTab.title, systemImage: appState.selectedTab.systemImage)
                .font(.title3.weight(.semibold))
                .labelStyle(.titleAndIcon)
            Spacer(minLength: 12)
            StatusBadge(text: sink.text, color: sink.color)
                .help("Ausgabe des Players (NDI, Simulation oder NullSink)")
            StatusBadge(text: "Worker: \(worker.displayName)", color: worker.color)
                .help(snapshot.workerService.detail)
            Button {
                menuBar.moveToMenuBar()
            } label: {
                Label("In Menubar", systemImage: "menubar.arrow.up.rectangle")
            }
            .help("Fenster schließen, Status bleibt in der Menüleiste (⌘M)")
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 12)
        .background(StudioStyle.headerBackground)
    }

    // MARK: Banners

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
        switch appState.selectedTab {
        case .status: StatusDashboardView(appState: appState)
        case .installer: InstallerView(appState: appState)
        case .logs: LogsView(appState: appState)
        case .settings: SettingsView(appState: appState)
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

/// Calm dark card with a fine border and a title row.
struct StudioCard<Accessory: View, Content: View>: View {
    let title: String
    let systemImage: String
    var subtitle: String?
    @ViewBuilder var accessory: () -> Accessory
    @ViewBuilder var content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: systemImage).foregroundStyle(.secondary)
                VStack(alignment: .leading, spacing: 1) {
                    Text(title).font(.headline)
                    if let subtitle {
                        Text(subtitle).font(.caption).foregroundStyle(.tertiary).lineLimit(1)
                    }
                }
                Spacer(minLength: 8)
                accessory()
            }
            content()
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .background(RoundedRectangle(cornerRadius: StudioStyle.cornerRadius).fill(StudioStyle.cardBackground))
        .overlay(RoundedRectangle(cornerRadius: StudioStyle.cornerRadius).strokeBorder(StudioStyle.border, lineWidth: 1))
    }
}

extension StudioCard where Accessory == EmptyView {
    init(title: String, systemImage: String, subtitle: String? = nil, @ViewBuilder content: @escaping () -> Content) {
        self.init(title: title, systemImage: systemImage, subtitle: subtitle, accessory: { EmptyView() }, content: content)
    }
}

/// `Label  value` row inside cards.
struct InfoRow<Value: View>: View {
    let label: String
    @ViewBuilder var value: () -> Value

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(label)
                .font(.callout)
                .foregroundStyle(.secondary)
                .frame(width: 118, alignment: .leading)
            value()
                .font(.callout)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

extension InfoRow where Value == Text {
    init(_ label: String, _ text: String) {
        self.init(label: label) { Text(text) }
    }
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
