import SwiftUI
import WallControlCore

/// Guided 7-step installation / update (spec §4, §6, §8.2).
struct InstallerView: View {
    @Bindable var appState: AppState

    private var isUpdate: Bool {
        appState.snapshot.playerService.runState != .notInstalled
            || appState.snapshot.workerService.runState != .notInstalled
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                prerequisiteHints
                stepsCard
                ForEach(appState.steps.filter { $0.state == .failed }) { step in
                    errorCard(step)
                }
                if let outcome = appState.lastInstallOutcome, !appState.isInstalling { outcomeCard(outcome) }
                configurationCard
                StudioCard(title: "Log", systemImage: "text.alignleft") {
                    LogFeedPanel(appState: appState, initialSource: .installer, showsActions: true, feedHeight: 280)
                }
            }
            .padding(20)
            .frame(maxWidth: 980, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .onAppear {
            if appState.prerequisiteReport == nil { appState.recheckPrerequisites() }
        }
    }

    // MARK: Steps

    private var stepsCard: some View {
        let steps = appState.steps
        let done = steps.filter { $0.state == .succeeded || $0.state == .warning || $0.state == .skipped }.count
        return StudioCard(title: "Installationsschritte", systemImage: "list.number",
                          subtitle: "\(done) von \(steps.count) erledigt") {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                if let total = totalDuration(steps, now: context.date) {
                    Text("Gesamt \(StudioFormat.duration(total))")
                        .font(.callout)
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                }
            }
        } content: {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(steps.enumerated()), id: \.element.id) { index, step in
                        if index > 0 { Divider().overlay(StudioStyle.border) }
                        stepRow(step, total: steps.count, now: context.date)
                    }
                }
            }
            actionRow
        }
    }

    private func stepRow(_ step: StepProgress, total: Int, now: Date) -> some View {
        HStack(alignment: .top, spacing: 12) {
            stepIcon(step.state)
                .frame(width: 20, height: 20)
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text("\(step.number)/\(total)")
                        .font(.caption.weight(.semibold))
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                    Text(step.title)
                        .font(.callout.weight(step.state == .running ? .semibold : .regular))
                        .foregroundStyle(step.state == .pending ? .secondary : .primary)
                    Spacer(minLength: 8)
                    Text(stepTiming(step, now: now))
                        .font(.caption)
                        .monospacedDigit()
                        .foregroundStyle(stepColor(step.state))
                }
                ForEach(Array(step.summaryLines.enumerated()), id: \.offset) { _, line in
                    Text(line)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .padding(.vertical, 8)
    }

    @ViewBuilder
    private func stepIcon(_ state: StepState) -> some View {
        switch state {
        case .running: ProgressView().controlSize(.small)
        case .pending: Image(systemName: "circle").foregroundStyle(.tertiary)
        case .succeeded: Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
        case .warning: Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
        case .failed: Image(systemName: "xmark.octagon.fill").foregroundStyle(.red)
        case .skipped: Image(systemName: "arrow.uturn.right.circle").foregroundStyle(.secondary)
        }
    }

    private func stepColor(_ state: StepState) -> Color {
        switch state {
        case .running, .warning: return .orange
        case .failed: return .red
        case .succeeded: return .green
        case .pending, .skipped: return .secondary
        }
    }

    private func stepTiming(_ step: StepProgress, now: Date) -> String {
        switch step.state {
        case .pending: return "ausstehend"
        case .skipped: return "übersprungen"
        case .running:
            guard let start = step.startedAt else { return "läuft" }
            return "läuft \(StudioFormat.duration(now.timeIntervalSince(start)))"
        case .succeeded, .warning, .failed:
            guard let start = step.startedAt, let end = step.endedAt else { return "" }
            return StudioFormat.duration(end.timeIntervalSince(start))
        }
    }

    private func totalDuration(_ steps: [StepProgress], now: Date) -> TimeInterval? {
        var sum: TimeInterval = 0
        var any = false
        for step in steps {
            guard let start = step.startedAt else { continue }
            any = true
            sum += (step.endedAt ?? (step.state == .running ? now : start)).timeIntervalSince(start)
        }
        return any ? sum : nil
    }

    private var actionRow: some View {
        HStack(spacing: 10) {
            if appState.isInstalling {
                Button(role: .cancel) { appState.cancelInstallation() } label: {
                    Label("Abbrechen", systemImage: "stop.circle")
                }
                ProgressView().controlSize(.small)
                Text("Installation läuft …").font(.callout).foregroundStyle(.secondary)
            } else {
                Button { appState.runInstallation() } label: {
                    Label(isUpdate ? "Update starten" : "Installation starten",
                          systemImage: isUpdate ? "arrow.triangle.2.circlepath" : "play.fill")
                        .padding(.horizontal, 6)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .disabled(appState.repoPath.isEmpty)
                if appState.repoPath.isEmpty {
                    Label("Repo-Pfad fehlt", systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
                    Button("Einstellungen öffnen") { appState.selectedTab = .settings }
                        .buttonStyle(.link)
                }
            }
            Spacer()
        }
        .padding(.top, 4)
    }

    // MARK: Error & outcome

    private func errorCard(_ step: StepProgress) -> some View {
        let error = step.actionableError
        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: "xmark.octagon.fill").foregroundStyle(.red)
                Text("Schritt \(step.number): \(error?.title ?? step.title) fehlgeschlagen").font(.headline)
            }
            if let error {
                labeled("Ursache", error.reason)
                labeled("Lösung", error.suggestedFix)
                ForEach(Self.commands(in: error.suggestedFix), id: \.self) { command in
                    CopyableCommand(command: command)
                }
                if !error.relevantLines.isEmpty {
                    VStack(alignment: .leading, spacing: 1) {
                        ForEach(Array(error.relevantLines.enumerated()), id: \.offset) { _, line in
                            Text(line)
                                .font(.system(.caption, design: .monospaced))
                                .foregroundStyle(.secondary)
                                .textSelection(.enabled)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: 8).fill(StudioStyle.insetBackground))
                }
            }
            HStack(spacing: 8) {
                Button { appState.resumeInstallation(from: step.id) } label: {
                    Label("Schritt wiederholen", systemImage: "arrow.clockwise")
                }
                .disabled(error?.canRetryStep == false)
                Button { appState.resumeInstallation(from: step.id) } label: {
                    Label("Ab hier fortsetzen", systemImage: "forward.end")
                }
                Button { appState.selectedTab = .logs } label: { Label("Logs ansehen", systemImage: "text.alignleft") }
                    .buttonStyle(.link)
            }
            .disabled(appState.isInstalling)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: StudioStyle.cornerRadius).fill(Color.red.opacity(0.09)))
        .overlay(RoundedRectangle(cornerRadius: StudioStyle.cornerRadius).strokeBorder(Color.red.opacity(0.4), lineWidth: 1))
    }

    private func labeled(_ title: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).font(.caption.weight(.semibold)).foregroundStyle(.secondary).textCase(.uppercase)
            Text(text).font(.callout).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
        }
    }

    /// Commands quoted as „…“ in a suggested fix (e.g. „pnpm install --force“).
    static func commands(in text: String) -> [String] {
        var result: [String] = []
        var rest = Substring(text)
        while let open = rest.firstIndex(of: "„") {
            let after = rest[rest.index(after: open)...]
            guard let close = after.firstIndex(where: { $0 == "“" || $0 == "”" }) else { break }
            let command = after[..<close].trimmingCharacters(in: .whitespaces)
            if command.contains(" "), !result.contains(command) { result.append(command) }
            rest = after[after.index(after: close)...]
        }
        return result
    }

    @ViewBuilder
    private func outcomeCard(_ outcome: InstallOutcome) -> some View {
        if outcome.overallSuccess || outcome.legacyCleanupCommand != nil {
            let color: Color = outcome.overallSuccess ? (outcome.hasWarnings ? .orange : .green) : .orange
            VStack(alignment: .leading, spacing: 8) {
                if outcome.overallSuccess {
                    Label(outcome.hasWarnings ? "Installation abgeschlossen – mit Warnungen" : "Installation erfolgreich abgeschlossen",
                          systemImage: outcome.hasWarnings ? "exclamationmark.triangle.fill" : "checkmark.seal.fill")
                        .font(.headline)
                        .foregroundStyle(color)
                }
                if let cleanup = outcome.legacyCleanupCommand {
                    Text("Alte Programmversionen gefunden. Zum Aufräumen im Terminal ausführen:")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                    CopyableCommand(command: cleanup)
                }
                if outcome.overallSuccess {
                    Button { appState.selectedTab = .status } label: { Label("Zum Status", systemImage: "gauge.with.dots.needle.33percent") }
                }
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: StudioStyle.cornerRadius).fill(color.opacity(0.08)))
            .overlay(RoundedRectangle(cornerRadius: StudioStyle.cornerRadius).strokeBorder(color.opacity(0.35), lineWidth: 1))
        }
    }

    // MARK: Prerequisite hints

    @ViewBuilder
    private var prerequisiteHints: some View {
        if let report = appState.prerequisiteReport {
            if report.homebrewPath == nil {
                hintCard(title: "Homebrew fehlt", systemImage: "mug", color: .orange) {
                    Text("Node.js, pnpm und ffmpeg werden über Homebrew installiert. Bitte Homebrew einmalig im Terminal "
                        + "installieren (offizieller Befehl von brew.sh), danach erneut prüfen.")
                    CopyableCommand(command: InstallerPipeline.homebrewInstallCommand)
                }
            }
            if report.ndiSDKPath == nil {
                hintCard(title: "NDI SDK nicht gefunden", systemImage: "antenna.radiowaves.left.and.right.slash", color: .yellow) {
                    Text("Ohne „NDI SDK for Apple“ baut der Player mit NullSink: Er läuft, sendet aber nichts an die Wand. "
                        + "SDK von ndi.video herunterladen und installieren (Standardpfad /Library/NDI SDK for Apple), "
                        + "danach erneut prüfen und Schritt 5 wiederholen.")
                }
            }
        } else if appState.isCheckingPrerequisites {
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text("Voraussetzungen werden geprüft …").font(.callout).foregroundStyle(.secondary)
            }
        }
    }

    private func hintCard<Content: View>(title: String, systemImage: String, color: Color,
                                         @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: systemImage).foregroundStyle(color)
                Text(title).font(.headline)
                Spacer()
                Button {
                    appState.recheckPrerequisites()
                } label: {
                    if appState.isCheckingPrerequisites {
                        ProgressView().controlSize(.small)
                    } else {
                        Label("Erneut prüfen", systemImage: "arrow.clockwise")
                    }
                }
                .disabled(appState.isCheckingPrerequisites)
            }
            content()
                .font(.callout)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: StudioStyle.cornerRadius).fill(color.opacity(0.08)))
        .overlay(RoundedRectangle(cornerRadius: StudioStyle.cornerRadius).strokeBorder(color.opacity(0.35), lineWidth: 1))
    }

    // MARK: Configuration

    private var configurationCard: some View {
        StudioCard(title: "Konfiguration & Update", systemImage: "slider.horizontal.3",
                   subtitle: appState.repoPath.isEmpty ? "Repo: nicht gesetzt" : "Repo: \(appState.repoPath)") {
            Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 12, verticalSpacing: 10) {
                GridRow {
                    formLabel("Update")
                    Toggle("Vorher „git pull“ im Repo ausführen", isOn: $appState.installRequest.runGitPull)
                }
                GridRow {
                    formLabel("Server-URL")
                    TextField("https://wall.example.org", text: $appState.installRequest.serverURL)
                        .textFieldStyle(.roundedBorder)
                }
                GridRow {
                    formLabel("Geräte-Token")
                    SecretTokenField(title: "Geräte-Token", text: $appState.installRequest.deviceToken)
                }
                GridRow {
                    formLabel("Medienordner")
                    TextField("~/WallMedia", text: $appState.installRequest.mediaDir)
                        .textFieldStyle(.roundedBorder)
                }
                GridRow {
                    formLabel("Encoder")
                    EncoderPicker(selection: $appState.installRequest.encoder)
                }
                GridRow(alignment: .center) {
                    formLabel("Monitor-Drehung")
                    RotationPickers(rotations: $appState.installRequest.rotations)
                }
                GridRow {
                    Color.clear.gridCellUnsizedAxes([.horizontal, .vertical])
                    HStack(spacing: 10) {
                        Button {
                            appState.testServerConnection(serverURL: appState.installRequest.serverURL,
                                                          token: appState.installRequest.deviceToken)
                        } label: {
                            Label("Verbindung testen", systemImage: "network")
                        }
                        .disabled(appState.isTestingConnection)
                        ConnectionTestStatus(isTesting: appState.isTestingConnection, result: appState.connectionTestResult)
                    }
                }
            }
            .disabled(appState.isInstalling)
        }
    }

    private func formLabel(_ text: String) -> some View {
        Text(text)
            .font(.callout)
            .foregroundStyle(.secondary)
            .gridColumnAlignment(.trailing)
    }
}

// MARK: - Shared form controls (InstallerView + SettingsView)

struct EncoderPicker: View {
    @Binding var selection: WorkerEncoder

    var body: some View {
        Picker("Encoder", selection: $selection) {
            Text("VideoToolbox (Hardware)").tag(WorkerEncoder.videotoolbox)
            Text("libx264 (Software)").tag(WorkerEncoder.libx264)
        }
        .labelsHidden()
        .fixedSize()
    }
}

/// Three `cw` / `ccw` pickers for `Monitor 1/2/3`.
struct RotationPickers: View {
    @Binding var rotations: [MonitorRotation]

    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            ForEach(0..<PlayerConfigDocument.senderCount, id: \.self) { index in
                VStack(alignment: .leading, spacing: 3) {
                    Text("Monitor \(index + 1)").font(.caption).foregroundStyle(.secondary)
                    Picker("Monitor \(index + 1)", selection: binding(index)) {
                        Text("cw").tag(MonitorRotation.cw)
                        Text("ccw").tag(MonitorRotation.ccw)
                    }
                    .labelsHidden()
                    .pickerStyle(.segmented)
                }
                .frame(width: 112, alignment: .leading)
            }
        }
    }

    private func binding(_ index: Int) -> Binding<MonitorRotation> {
        Binding(
            get: { rotations.indices.contains(index) ? rotations[index] : .cw },
            set: { value in
                var updated = rotations
                while updated.count < PlayerConfigDocument.senderCount { updated.append(.cw) }
                updated[index] = value
                rotations = updated
            }
        )
    }
}
