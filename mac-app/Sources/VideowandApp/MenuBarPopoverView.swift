import SwiftUI
import WallControlCore

// MARK: - Shared status presentation (also used by the main window views)

extension OverallHealth {
    var color: Color {
        switch self {
        case .healthy: return .green
        case .warning: return .orange
        case .error: return .red
        }
    }

    var headline: String {
        switch self {
        case .healthy: return "Videowand läuft"
        case .warning: return "Videowand: Warnung"
        case .error: return "Videowand: Fehler"
        }
    }
}

extension ServiceRunState {
    var displayName: String {
        switch self {
        case .running: return "Läuft"
        case .stopped: return "Gestoppt"
        case .crashLoop: return "Stürzt ab"
        case .notInstalled: return "Nicht installiert"
        case .unknown: return "Unbekannt"
        }
    }

    var color: Color {
        switch self {
        case .running: return .green
        case .stopped, .notInstalled, .unknown: return .orange
        case .crashLoop: return .red
        }
    }
}

/// Small filled circle in a status colour.
struct StatusDot: View {
    let color: Color
    var size: CGFloat = 8

    var body: some View {
        Circle()
            .fill(color)
            .frame(width: size, height: size)
            .shadow(color: color.opacity(0.6), radius: 2)
            .accessibilityHidden(true)
    }
}

/// Capsule badge such as `NDI aktiv` / `NullSink`.
struct StatusBadge: View {
    let text: String
    let color: Color

    var body: some View {
        HStack(spacing: 5) {
            StatusDot(color: color, size: 6)
            Text(text).font(.caption.weight(.medium))
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .background(Capsule().fill(color.opacity(0.15)))
        .overlay(Capsule().strokeBorder(color.opacity(0.35), lineWidth: 1))
    }
}

extension RuntimeSnapshot {
    /// `(text, colour)` of the NDI/NullSink badge.
    var sinkBadge: (text: String, color: Color) {
        guard let player else { return ("NDI ?", .secondary) }
        if !player.isFresh { return ("Status veraltet", .orange) }
        switch player.sinkKind {
        case .ndi: return player.ndiActive ? ("NDI aktiv", .green) : ("NDI inaktiv", .orange)
        case .null: return ("NullSink", .orange)
        case .simulation:
            return player.ndiActive ? (player.sinkKind.activeLabel, .orange) : ("NDI inaktiv", .orange)
        case .unknown: return ("NDI ?", .secondary)
        }
    }
}

// MARK: - Popover

/// Content of the menu bar popover (spec §8.3): traffic light, sink badge, player/worker lines and quick actions.
struct MenuBarPopoverView: View {
    let appState: AppState
    let menuBar: MenuBarController

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            header
            Divider().overlay(Color.white.opacity(0.1))
            serviceLines
            if let notice = appState.notice { noticeRow(notice) }
            if appState.appRestartRecommended { restartHint }
            actions
            Divider().overlay(Color.white.opacity(0.1))
            footer
        }
        .padding(14)
        .frame(width: 320)
        .background(Color(nsColor: .windowBackgroundColor))
        .preferredColorScheme(.dark)
    }

    // MARK: Sections

    private var header: some View {
        let health = appState.menuBarHealth
        let snapshot = appState.snapshot
        let badge = snapshot.sinkBadge
        return HStack(alignment: .top, spacing: 10) {
            StatusDot(color: health.color, size: 12).padding(.top, 3)
            VStack(alignment: .leading, spacing: 2) {
                Text(appState.isInstalling ? "Installation läuft …" : health.headline)
                    .font(.headline)
                Text(snapshot.statusSummary)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
            Spacer(minLength: 8)
            StatusBadge(text: badge.text, color: badge.color)
        }
    }

    private var serviceLines: some View {
        let snapshot = appState.snapshot
        return VStack(alignment: .leading, spacing: 8) {
            serviceLine(name: "Player", state: snapshot.playerService.runState, detail: playerDetail(snapshot))
            serviceLine(name: "Worker", state: snapshot.workerService.runState, detail: workerDetail(snapshot))
        }
    }

    private func serviceLine(name: String, state: ServiceRunState, detail: String?) -> some View {
        HStack(spacing: 8) {
            StatusDot(color: state.color)
            Text(name).font(.subheadline.weight(.semibold)).frame(width: 52, alignment: .leading)
            Text(([state.displayName] + (detail.map { [$0] } ?? [])).joined(separator: " · "))
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .truncationMode(.middle)
        }
    }

    private func playerDetail(_ snapshot: RuntimeSnapshot) -> String? {
        guard let file = snapshot.player?.currentFile, !file.isEmpty else { return nil }
        return (file as NSString).lastPathComponent
    }

    private func workerDetail(_ snapshot: RuntimeSnapshot) -> String? {
        guard snapshot.workerService.runState == .running else { return nil }
        guard let worker = snapshot.worker else { return nil }
        if !worker.isFresh { return "Status veraltet" }
        return worker.serverReachable ? "Server OK" : "Server nicht erreichbar"
    }

    private func noticeRow(_ notice: AppNotice) -> some View {
        let color: Color = notice.kind == .error ? .red : notice.kind == .warning ? .orange : .accentColor
        return HStack(alignment: .top, spacing: 8) {
            Image(systemName: notice.kind == .info ? "info.circle.fill" : "exclamationmark.triangle.fill")
                .foregroundStyle(color)
            VStack(alignment: .leading, spacing: 2) {
                Text(notice.title).font(.caption.weight(.semibold))
                if !notice.message.isEmpty {
                    Text(notice.message).font(.caption).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 4)
            Button { appState.dismissNotice() } label: { Image(systemName: "xmark") }
                .buttonStyle(.borderless)
                .help("Hinweis schließen")
        }
        .padding(8)
        .background(RoundedRectangle(cornerRadius: 8).fill(color.opacity(0.12)))
    }

    private var restartHint: some View {
        Button {
            appState.relaunchUpdatedApp()
        } label: {
            Label("Neue Version der Kontroll-App starten", systemImage: "arrow.clockwise.circle")
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .buttonStyle(.borderedProminent)
        .tint(.orange)
        .disabled(appState.isInstalling)
    }

    private var actions: some View {
        let busy = appState.serviceActionsInProgress
        return VStack(spacing: 6) {
            actionButton("Player neu starten", systemImage: "arrow.clockwise") { appState.restartPlayer() }
                .disabled(busy.contains(ControlPaths.playerLabel))
            actionButton("Worker neu starten", systemImage: "arrow.clockwise") { appState.restartWorker() }
                .disabled(busy.contains(ControlPaths.workerLabel))
            actionButton("Logs ansehen", systemImage: "text.alignleft") { menuBar.openMainWindow(tab: .logs) }
        }
    }

    private var footer: some View {
        VStack(spacing: 6) {
            actionButton("Kontroll-Fenster öffnen", systemImage: "macwindow") { menuBar.openMainWindow(tab: .overview) }
            Button {
                menuBar.quitApp()
            } label: {
                VStack(alignment: .leading, spacing: 1) {
                    Label("Kontroll-App beenden", systemImage: "power")
                    Text("Player & Worker laufen weiter")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .padding(.leading, 24)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .buttonStyle(.plain)
            .padding(.vertical, 4)
            .padding(.horizontal, 8)
        }
    }

    private func actionButton(_ title: String, systemImage: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: systemImage)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .buttonStyle(.bordered)
        .controlSize(.regular)
    }
}
