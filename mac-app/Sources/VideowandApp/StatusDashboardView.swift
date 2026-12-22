import AppKit
import SwiftUI
import WallControlCore

/// Day-to-day control center (spec §8.2): Player, Live-Vorschau, Worker, Mac & Speicher.
struct StatusDashboardView: View {
    let appState: AppState
    @State private var preview: LivePreviewTarget = .still(isStale: false)

    private let columns = [GridItem(.adaptive(minimum: 340, maximum: 720), spacing: 16, alignment: .top)]

    var body: some View {
        ScrollView {
            LazyVGrid(columns: columns, alignment: .leading, spacing: 16) {
                playerCard
                previewCard
                workerCard
                macCard
            }
            .padding(20)
        }
        .onAppear {
            appState.refreshStatusNow()
            if appState.prerequisiteReport == nil { appState.recheckPrerequisites() }
        }
    }

    // MARK: Player

    private var playerCard: some View {
        let snapshot = appState.snapshot
        let service = snapshot.playerService
        let player = snapshot.player
        let sink = snapshot.sinkBadge
        let busy = appState.serviceActionsInProgress.contains(ControlPaths.playerLabel)
        return StudioCard(title: "Player", systemImage: "play.rectangle", subtitle: ControlPaths.playerLabel) {
            StatusBadge(text: sink.text, color: sink.color)
        } content: {
            serviceLine(service)
            if let player {
                VStack(alignment: .leading, spacing: 6) {
                    InfoRow(label: "Aktueller Clip") {
                        Text(player.currentFile.map { ($0 as NSString).lastPathComponent } ?? "–")
                            .lineLimit(1)
                            .truncationMode(.middle)
                            .help(player.currentFile ?? "")
                    }
                    InfoRow(label: "Position") {
                        Text(StudioFormat.clock(player.positionSeconds)).monospacedDigit()
                    }
                    InfoRow(label: "Ausgabe") {
                        Text(sinkDescription(player))
                            .foregroundStyle(player.sinkKind == .ndi && player.ndiActive ? Color.primary : Color.orange)
                    }
                    if player.calibrationActive {
                        InfoRow("Kalibrierung", "Testbild aktiv")
                    }
                }
                counterGrid(player)
                    .opacity(player.isFresh ? 1 : 0.5)
            } else {
                Text("Noch kein Player-Status (.player-status.json) gefunden.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }
            HStack(spacing: 8) {
                Button { appState.restartPlayer() } label: { Label("Neu starten", systemImage: "arrow.clockwise") }
                Button { appState.stopService(ControlPaths.playerLabel) } label: { Label("Stoppen", systemImage: "stop.fill") }
                    .disabled(service.runState == .notInstalled || service.runState == .stopped)
                if busy { ProgressView().controlSize(.small) }
            }
            .disabled(busy)
        }
    }

    private func sinkDescription(_ player: PlayerTelemetry) -> String {
        if !player.isFresh { return "Status veraltet (> \(Int(RuntimeStatusMonitor.statusMaxAge)) s)" }
        switch player.sinkKind {
        case .ndi: return player.ndiActive ? "NDI aktiv · WALL-1..3" : "NDI inaktiv"
        case .simulation: return player.ndiActive ? "\(player.sinkKind.activeLabel) · Fenster statt WALL-1..3" : "NDI inaktiv"
        case .null: return "NullSink – kein NDI SDK, keine Ausgabe an die Wand"
        case .unknown: return "unbekannt"
        }
    }

    private func counterGrid(_ player: PlayerTelemetry) -> some View {
        HStack(spacing: 8) {
            counter("Sent", player.sent, warn: false)
            counter("Repeated", player.repeated, warn: player.repeated > 0)
            counter("Skipped", player.skippedFiles, warn: player.skippedFiles > 0)
            counter("Black", player.blackFrames, warn: player.blackFrames > 0)
        }
    }

    private func counter(_ title: String, _ value: Int, warn: Bool) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).font(.caption2).foregroundStyle(.secondary).textCase(.uppercase)
            Text(StudioFormat.count(value))
                .font(.system(.title3, design: .rounded).weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(warn ? Color.orange : Color.primary)
                .lineLimit(1)
                .minimumScaleFactor(0.6)
        }
        .padding(8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 8).fill(StudioStyle.insetBackground))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(StudioStyle.border, lineWidth: 1))
    }

    // MARK: Preview

    private var previewCard: some View {
        let snapshot = appState.snapshot
        let stillIsStale: Bool? = if case let .still(isStale) = preview { isStale } else { nil }
        return StudioCard(title: "Live-Vorschau", systemImage: "rectangle.split.3x1",
                          subtitle: stillIsStale == nil ? nil : ".player-preview.jpg") {
            if stillIsStale != nil {
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    Text(StudioFormat.age(since: snapshot.previewModifiedAt, now: context.date))
                        .font(.caption)
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                }
            }
        } content: {
            ZStack {
                RoundedRectangle(cornerRadius: 8).fill(Color.black)
                LivePreviewView(mediaDirectory: appState.paths.mediaDirectory,
                                showsProgressBar: appState.isProgressBarOn,
                                onChange: { preview = $0 })
                if let stillIsStale {
                    TimelineView(.periodic(from: .now, by: 5)) { context in
                        previewImage(snapshot, statusIsStale: stillIsStale, now: context.date)
                    }
                }
            }
            .frame(maxWidth: .infinity)
            .aspectRatio(16.0 / 5.0, contentMode: .fit)
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(StudioStyle.border, lineWidth: 1))
            .clipShape(RoundedRectangle(cornerRadius: 8))
            HStack(spacing: 16) {
                Label("Playlist: \(snapshot.playlistCount) Einträge", systemImage: "list.bullet")
                    .monospacedDigit()
                Label("Rev \(snapshot.playlistRevision)", systemImage: "number")
                    .monospacedDigit()
            }
            .font(.callout)
            .foregroundStyle(.secondary)
            progressBarToggle
            TimelineView(.periodic(from: .now, by: 1)) { context in
                Text("Status aktualisiert \(StudioFormat.age(since: appState.lastSnapshotAt, now: context.date))")
                    .font(.caption)
                    .monospacedDigit()
                    .foregroundStyle(.tertiary)
            }
        }
    }

    private var progressBarToggle: some View {
        VStack(alignment: .leading, spacing: 4) {
            Toggle("Laufzeitbalken", isOn: Binding(
                get: { appState.isProgressBarOn },
                set: { appState.setProgressBarEnabled($0) }))
                .toggleStyle(.switch)
                .controlSize(.small)
                .disabled(appState.progressBarSwitch.isSending)
                .help("Zeigt am unteren Rand der Wand, wie lange ein Beitrag noch läuft.")
            if let error = appState.progressBarSwitch.errorMessage {
                Text(error)
                    .font(.caption)
                    .foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    @ViewBuilder
    private func previewImage(_ snapshot: RuntimeSnapshot, statusIsStale: Bool, now: Date) -> some View {
        let stale = statusIsStale
            || snapshot.previewModifiedAt.map { now.timeIntervalSince($0) > RuntimeStatusMonitor.statusMaxAge } ?? true
        ZStack {
            if let data = snapshot.previewImageData, let image = NSImage(data: data) {
                Image(nsImage: image)
                    .resizable()
                    .interpolation(.medium)
                    .aspectRatio(contentMode: .fit)
                    .opacity(stale ? 0.4 : 1)
                if stale {
                    Label("Vorschau veraltet", systemImage: "clock.badge.exclamationmark")
                        .font(.caption.weight(.semibold))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(Capsule().fill(Color.black.opacity(0.7)))
                        .foregroundStyle(.orange)
                }
            } else {
                VStack(spacing: 6) {
                    Image(systemName: "photo").font(.title).foregroundStyle(.tertiary)
                    Text("Keine Vorschau verfügbar").font(.callout).foregroundStyle(.secondary)
                    Text("Der Player schreibt das Vorschaubild, sobald er läuft.")
                        .font(.caption).foregroundStyle(.tertiary)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    // MARK: Worker

    private var workerCard: some View {
        let snapshot = appState.snapshot
        let service = snapshot.workerService
        let worker = snapshot.worker
        let busy = appState.serviceActionsInProgress.contains(ControlPaths.workerLabel)
        return StudioCard(title: "Worker", systemImage: "arrow.down.circle", subtitle: ControlPaths.workerLabel) {
            serverBadge(worker)
        } content: {
            serviceLine(service)
            VStack(alignment: .leading, spacing: 6) {
                InfoRow(label: "Server") {
                    Text(appState.savedConfiguration.serverURL.isEmpty ? "nicht konfiguriert" : appState.savedConfiguration.serverURL)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .textSelection(.enabled)
                }
                if let worker {
                    InfoRow(label: "Letzter Heartbeat") {
                        TimelineView(.periodic(from: .now, by: 1)) { context in
                            Text(StudioFormat.age(since: worker.lastHeartbeatOkAt, now: context.date)).monospacedDigit()
                        }
                    }
                    if let error = worker.lastServerError, !error.isEmpty {
                        InfoRow(label: "Letzter Fehler") {
                            Text(error)
                                .foregroundStyle(.red)
                                .textSelection(.enabled)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                InfoRow(label: "Encoder") {
                    Text(appState.savedConfiguration.encoder.rawValue).font(.system(.callout, design: .monospaced))
                }
                InfoRow(label: "Aktiver Job") {
                    Text(worker?.activeJobDescription ?? "kein Job aktiv")
                        .foregroundStyle(worker?.activeJobDescription == nil ? .secondary : .primary)
                        .lineLimit(2)
                }
            }
            ConnectionTestStatus(isTesting: appState.isTestingConnection, result: appState.connectionTestResult)
            HStack(spacing: 8) {
                Button { appState.restartWorker() } label: { Label("Neu starten", systemImage: "arrow.clockwise") }
                    .disabled(busy)
                Button { appState.stopService(ControlPaths.workerLabel) } label: { Label("Stoppen", systemImage: "stop.fill") }
                    .disabled(busy || service.runState == .notInstalled || service.runState == .stopped)
                Button { appState.testServerConnection() } label: { Label("Verbindung testen", systemImage: "network") }
                    .disabled(appState.isTestingConnection)
                if busy { ProgressView().controlSize(.small) }
            }
        }
    }

    private func serverBadge(_ worker: WorkerTelemetry?) -> some View {
        guard let worker else { return StatusBadge(text: "Server ?", color: .secondary) }
        if !worker.isFresh { return StatusBadge(text: "Status veraltet", color: .orange) }
        return worker.serverReachable
            ? StatusBadge(text: "Server OK", color: .green)
            : StatusBadge(text: "Server nicht erreichbar", color: .red)
    }

    // MARK: Mac & storage

    private var macCard: some View {
        let snapshot = appState.snapshot
        let total = snapshot.mediaUsedBytes + snapshot.diskFreeBytes
        return StudioCard(title: "Mac & Speicher", systemImage: "desktopcomputer") {
            Button {
                appState.recheckPrerequisites()
                appState.refreshStatusNow()
            } label: {
                if appState.isCheckingPrerequisites {
                    ProgressView().controlSize(.small)
                } else {
                    Image(systemName: "arrow.clockwise")
                }
            }
            .buttonStyle(.borderless)
            .help("Kiosk-Check und Speicher neu prüfen")
            .disabled(appState.isCheckingPrerequisites)
        } content: {
            VStack(alignment: .leading, spacing: 6) {
                InfoRow(label: "Medienordner") {
                    Text(appState.savedConfiguration.mediaDir.isEmpty ? "~/WallMedia" : appState.savedConfiguration.mediaDir)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                InfoRow(label: "Belegt") {
                    Text("\(StudioFormat.bytes(snapshot.mediaUsedBytes)) · frei \(StudioFormat.bytes(snapshot.diskFreeBytes))")
                        .monospacedDigit()
                }
                if total > 0 {
                    ProgressView(value: Double(snapshot.mediaUsedBytes), total: Double(total))
                        .tint(snapshot.diskFreeBytes < 5_000_000_000 ? .orange : .accentColor)
                }
            }
            kioskSection
            Button {
                appState.selectedTab = .installer
            } label: {
                Label("Installation / Update öffnen", systemImage: "shippingbox")
            }
        }
    }

    @ViewBuilder
    private var kioskSection: some View {
        if let report = appState.prerequisiteReport {
            if let kiosk = report.kiosk {
                if kiosk.allZero {
                    Label("Kiosk: Ruhezustand aus ✓", systemImage: "checkmark.seal.fill")
                        .font(.callout)
                        .foregroundStyle(.green)
                } else {
                    VStack(alignment: .leading, spacing: 6) {
                        Label("Kiosk: Mac kann einschlafen (\(kioskSleepDetails(kiosk)))", systemImage: "moon.zzz.fill")
                            .font(.callout)
                            .foregroundStyle(.orange)
                        Text("Für den Dauerbetrieb im Terminal ausführen:")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        CopyableCommand(command: InstallerPipeline.kioskCommand)
                    }
                }
            } else {
                Label("Kiosk-Status konnte nicht gelesen werden (pmset)", systemImage: "questionmark.circle")
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }
        } else {
            HStack(spacing: 6) {
                ProgressView().controlSize(.small)
                Text("Kiosk-Einstellungen werden geprüft …").font(.callout).foregroundStyle(.secondary)
            }
        }
    }

    private func kioskSleepDetails(_ kiosk: KioskStatus) -> String {
        var parts: [String] = []
        if !kiosk.sleepZero { parts.append("sleep") }
        if !kiosk.displaySleepZero { parts.append("displaysleep") }
        if !kiosk.diskSleepZero { parts.append("disksleep") }
        return parts.joined(separator: ", ")
    }

    // MARK: Shared

    private func serviceLine(_ service: ServiceState) -> some View {
        HStack(spacing: 8) {
            StatusDot(color: service.runState.color, size: 9)
            Text(service.runState.displayName).font(.callout.weight(.semibold))
            Text(service.detail.caseInsensitiveCompare(service.runState.displayName) == .orderedSame ? "" : service.detail)
                .font(.callout)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .truncationMode(.tail)
            Spacer(minLength: 0)
            if let pid = service.pid {
                Text("PID \(pid)").font(.caption).monospacedDigit().foregroundStyle(.tertiary)
            }
        }
    }
}
