import SwiftUI
import WallControlCore

/// The overview: live preview, render jobs, services, system & storage in one flat column.
struct StatusDashboardView: View {
    let appState: AppState
    @State private var preview: LivePreviewTarget = .still(isStale: false)

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 26) {
                previewSection
                Divider().overlay(StudioStyle.border)
                renderJobsSection
                Divider().overlay(StudioStyle.border)
                servicesSection
                Divider().overlay(StudioStyle.border)
                systemSection
            }
            .padding(24)
            .frame(maxWidth: 1120, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .onAppear {
            appState.refreshStatusNow()
            if appState.prerequisiteReport == nil { appState.recheckPrerequisites() }
        }
    }

    private func sectionTitle(_ title: String) -> some View {
        Text(title).font(.title3.weight(.semibold))
    }

    // MARK: Preview

    private var previewSection: some View {
        let snapshot = appState.snapshot
        return VStack(alignment: .leading, spacing: 14) {
            TimelineView(.periodic(from: .now, by: 5)) { context in
                previewSurface(snapshot, now: context.date)
            }
            HStack(alignment: .top, spacing: 16) {
                previewMetadata(snapshot)
                Spacer(minLength: 12)
                progressBarToggle
            }
        }
    }

    private func previewSurface(_ snapshot: RuntimeSnapshot, now: Date) -> some View {
        let isStill: Bool
        var stale = false
        if case let .still(statusIsStale) = preview {
            isStill = true
            stale = statusIsStale || (snapshot.previewImageData != nil && snapshot.previewModifiedAt
                .map { now.timeIntervalSince($0) > RuntimeStatusMonitor.statusMaxAge } ?? true)
        } else {
            isStill = false
        }
        let ratio = CGFloat(3240 + 2 * snapshot.bezelPx) / 1920.0
        return LivePreviewView(mediaDirectory: appState.paths.mediaDirectory,
                               bezelPx: snapshot.bezelPx,
                               showsProgressBar: appState.isProgressBarOn,
                               stillImageData: snapshot.previewImageData,
                               stillIsStale: stale,
                               onChange: { preview = $0 })
            .aspectRatio(ratio, contentMode: .fit)
            .frame(maxWidth: 420 * ratio) // caps the height at 420 inside the scroll view
            .overlay {
                if isStill && snapshot.previewImageData == nil && !stale {
                    VStack(spacing: 6) {
                        Image(systemName: "photo").font(.title).foregroundStyle(.tertiary)
                        Text("Keine Vorschau verfügbar").font(.callout).foregroundStyle(.secondary)
                        Text("Der Player schreibt das Vorschaubild, sobald er läuft.")
                            .font(.caption).foregroundStyle(.tertiary)
                    }
                } else if stale {
                    Label("Vorschau veraltet", systemImage: "clock.badge.exclamationmark")
                        .font(.caption.weight(.semibold))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(Capsule().fill(Color.black.opacity(0.7)))
                        .foregroundStyle(.orange)
                }
            }
            .frame(maxWidth: .infinity)
            .padding(14)
            .background(RoundedRectangle(cornerRadius: 12).fill(Color(red: 5 / 255, green: 5 / 255, blue: 7 / 255)))
            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(StudioStyle.border, lineWidth: 1))
    }

    private func previewMetadata(_ snapshot: RuntimeSnapshot) -> some View {
        let player = snapshot.player
        let file = player?.currentFile.map { ($0 as NSString).lastPathComponent }
        return VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Text(file ?? "Kein Clip")
                    .font(.title3.weight(.semibold))
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .help(player?.currentFile ?? "")
                if let player {
                    Text(StudioFormat.clock(player.positionSeconds))
                        .font(.system(.body, design: .monospaced))
                        .foregroundStyle(.secondary)
                    if player.calibrationActive { StatusBadge(text: "Kalibrierung", color: .orange) }
                }
            }
            Text("Playlist: \(snapshot.playlistCount) Einträge · Rev \(snapshot.playlistRevision)")
                .font(.callout)
                .monospacedDigit()
                .foregroundStyle(.secondary)
        }
    }

    private var progressBarToggle: some View {
        VStack(alignment: .trailing, spacing: 4) {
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
                    .multilineTextAlignment(.trailing)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: 280, alignment: .trailing)
            }
        }
    }

    // MARK: Render jobs

    @ViewBuilder
    private var renderJobsSection: some View {
        switch RenderJobsPresentation.make(from: appState.snapshot.worker) {
        case .unavailable:
            VStack(alignment: .leading, spacing: 12) {
                sectionTitle("Renderjobs")
                Text("Kein Worker-Status verfügbar").font(.callout).foregroundStyle(.secondary)
            }
        case let .stale(content):
            renderJobs(content, isStale: true)
        case let .fresh(content):
            renderJobs(content, isStale: false)
        }
    }

    private func renderJobs(_ content: RenderJobsContent, isStale: Bool) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                sectionTitle("Renderjobs")
                if content.activeJob != nil && !isStale { StatusBadge(text: "1 aktiv", color: .accentColor) }
                if !content.queued.isEmpty { StatusBadge(text: "\(content.queued.count) geplant", color: .secondary) }
                if !content.failed.isEmpty { StatusBadge(text: "\(content.failed.count) Fehler", color: .red) }
                if isStale { StatusBadge(text: "Status veraltet", color: .orange) }
                Spacer()
                if let window = content.renderWindow {
                    Text("Nachtfenster \(window)").font(.callout).monospacedDigit().foregroundStyle(.secondary)
                }
            }
            renderJobsList(content, isStale: isStale)
                .opacity(isStale ? 0.55 : 1)
        }
    }

    private func renderJobsList(_ content: RenderJobsContent, isStale: Bool) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            if let active = content.activeJob { activeJobBand(active, isStale: isStale) }
            if !content.queued.isEmpty || !content.failed.isEmpty {
                VStack(spacing: 0) {
                    ForEach(Array((content.queued + content.failed).enumerated()), id: \.offset) { index, job in
                        if index > 0 { Divider().overlay(StudioStyle.border) }
                        queuedRow(job, renderWindow: content.renderWindow)
                    }
                }
            } else if content.hasNoOpenJobs {
                Text("Keine offenen Renderjobs").font(.callout).foregroundStyle(.secondary)
            }
            if !content.recent.isEmpty {
                Text("Zuletzt abgeschlossen")
                    .font(.callout.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .padding(.top, 4)
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(content.recent.enumerated()), id: \.offset) { _, job in completedRow(job) }
                }
            }
        }
    }

    private func activeJobBand(_ job: ActiveRenderJob, isStale: Bool) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Text(job.title).font(.headline).lineLimit(1).truncationMode(.middle)
                kindBadge(job.jobType)
                Spacer()
                if isStale {
                    Text("Status veraltet").font(.callout).foregroundStyle(.secondary)
                } else if let start = job.startedAt {
                    TimelineView(.periodic(from: .now, by: 1)) { context in
                        Text(StudioFormat.clock(max(0, context.date.timeIntervalSince(start))))
                            .font(.callout)
                            .monospacedDigit()
                            .foregroundStyle(.secondary)
                    }
                }
            }
            if let progress = job.progress {
                HStack(spacing: 12) {
                    ProgressView(value: min(100, max(0, progress)), total: 100)
                    Text("\(Int(progress.rounded())) %")
                        .font(.system(.title2, design: .monospaced).weight(.semibold))
                        .frame(minWidth: 72, alignment: .trailing)
                }
            } else if !isStale {
                ProgressView().controlSize(.small)
            }
        }
        .padding(14)
        .background(RoundedRectangle(cornerRadius: 10).fill(StudioStyle.cardBackground))
    }

    private func kindBadge(_ kind: RenderJobKind) -> some View {
        Text(kind.displayName)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(.secondary)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(Capsule().fill(Color.white.opacity(0.07)))
    }

    private func queuedRow(_ job: QueuedRenderJob, renderWindow: String?) -> some View {
        let failed = job.status == "fehler"
        return VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 8) {
                Text(job.title).font(.callout).lineLimit(1).truncationMode(.middle)
                kindBadge(job.jobType)
                Spacer()
                Text(failed ? "Fehler" : RenderJobsPresentation.scheduleLabel(for: job, renderWindow: renderWindow))
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(failed ? Color.red : Color.secondary)
            }
            if failed, let error = job.error { errorText(error) }
        }
        .padding(.vertical, 8)
    }

    private func completedRow(_ job: CompletedRenderJob) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 8) {
                Image(systemName: job.ok ? "checkmark.circle.fill" : "xmark.circle.fill")
                    .foregroundStyle(job.ok ? Color.green : Color.red)
                Text(job.title).font(.callout).lineLimit(1).truncationMode(.middle)
                kindBadge(job.jobType)
                Spacer()
                if let finished = job.finishedAt {
                    TimelineView(.periodic(from: .now, by: 5)) { context in
                        Text(StudioFormat.age(since: finished, now: context.date))
                            .font(.caption)
                            .monospacedDigit()
                            .foregroundStyle(.secondary)
                    }
                }
            }
            if !job.ok, let error = job.error { errorText(error) }
        }
    }

    private func errorText(_ error: String) -> some View {
        Text(error)
            .font(.caption)
            .foregroundStyle(.red)
            .lineLimit(4)
            .textSelection(.enabled)
            .help(error)
    }

    // MARK: Services

    private var servicesSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            sectionTitle("Dienste")
            playerRow
            Divider().overlay(StudioStyle.border)
            workerRow
        }
    }

    private var playerRow: some View {
        let snapshot = appState.snapshot
        let service = snapshot.playerService
        let sink = snapshot.sinkBadge
        return serviceRow(name: "Player", label: ControlPaths.playerLabel, service: service,
                          badge: StatusBadge(text: sink.text, color: sink.color),
                          restart: { appState.restartPlayer() }) {
            if let player = snapshot.player {
                HStack(spacing: 14) {
                    counter("Sent", player.sent, warn: false)
                    counter("Repeated", player.repeated, warn: player.repeated > 0)
                    counter("Skipped", player.skippedFiles, warn: player.skippedFiles > 0)
                    counter("Black", player.blackFrames, warn: player.blackFrames > 0)
                }
                .opacity(player.isFresh ? 1 : 0.5)
            } else {
                Text("Noch kein Player-Status (.player-status.json) gefunden.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private func counter(_ title: String, _ value: Int, warn: Bool) -> some View {
        Text("\(title) \(StudioFormat.count(value))")
            .font(.callout)
            .monospacedDigit()
            .foregroundStyle(warn ? Color.orange : Color.secondary)
    }

    private var workerRow: some View {
        let worker = appState.snapshot.worker
        let server = appState.savedConfiguration.serverURL
        return serviceRow(name: "Worker", label: ControlPaths.workerLabel, service: appState.snapshot.workerService,
                          badge: serverBadge(worker), restart: { appState.restartWorker() }) {
            HStack(spacing: 14) {
                Text(server.isEmpty ? "nicht konfiguriert" : server)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .textSelection(.enabled)
                if let worker {
                    TimelineView(.periodic(from: .now, by: 1)) { context in
                        Text("Heartbeat \(StudioFormat.age(since: worker.lastHeartbeatOkAt, now: context.date))")
                            .monospacedDigit()
                    }
                }
                Text(appState.savedConfiguration.encoder.rawValue)
                    .font(.system(.callout, design: .monospaced))
            }
            .font(.callout)
            .foregroundStyle(.secondary)
            if let error = worker?.lastServerError, !error.isEmpty { errorText(error) }
        }
    }

    private func serverBadge(_ worker: WorkerTelemetry?) -> StatusBadge {
        guard let worker else { return StatusBadge(text: "Server ?", color: .secondary) }
        if !worker.isFresh { return StatusBadge(text: "Status veraltet", color: .orange) }
        return worker.serverReachable
            ? StatusBadge(text: "Server OK", color: .green)
            : StatusBadge(text: "Server nicht erreichbar", color: .red)
    }

    private func serviceRow<Details: View>(name: String, label: String, service: ServiceState, badge: StatusBadge,
                                           restart: @escaping () -> Void,
                                           @ViewBuilder details: () -> Details) -> some View {
        let busy = appState.serviceActionsInProgress.contains(label)
        return HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    StatusDot(color: service.runState.color, size: 9)
                    Text(name).font(.headline)
                    badge
                    Text(service.runState.displayName)
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .help(service.detail)
                    if let pid = service.pid {
                        Text("PID \(pid)").font(.caption).monospacedDigit().foregroundStyle(.tertiary)
                    }
                }
                details()
            }
            Spacer(minLength: 8)
            if busy { ProgressView().controlSize(.small) }
            Button(action: restart) { Label("Neu starten", systemImage: "arrow.clockwise") }
                .disabled(busy)
            Button { appState.stopService(label) } label: { Label("Stoppen", systemImage: "stop.fill") }
                .disabled(busy || service.runState == .notInstalled || service.runState == .stopped)
        }
        .padding(.vertical, 4)
    }

    // MARK: System & storage

    private var systemSection: some View {
        let snapshot = appState.snapshot
        let total = snapshot.mediaUsedBytes + snapshot.diskFreeBytes
        let mediaDir = appState.savedConfiguration.mediaDir
        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                sectionTitle("System & Speicher")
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
            }
            Text("Medienordner: \(mediaDir.isEmpty ? "~/WallMedia" : mediaDir)")
                .font(.callout)
                .lineLimit(1)
                .truncationMode(.middle)
                .textSelection(.enabled)
            Text("Belegt \(StudioFormat.bytes(snapshot.mediaUsedBytes)) · Frei \(StudioFormat.bytes(snapshot.diskFreeBytes))")
                .font(.callout)
                .monospacedDigit()
                .foregroundStyle(.secondary)
            if total > 0 {
                ProgressView(value: Double(snapshot.mediaUsedBytes), total: Double(total))
                    .tint(snapshot.diskFreeBytes < 5_000_000_000 ? .orange : .accentColor)
            }
            kioskStatus
        }
    }

    @ViewBuilder
    private var kioskStatus: some View {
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
}
