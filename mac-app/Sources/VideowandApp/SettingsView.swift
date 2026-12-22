import AppKit
import SwiftUI
import WallControlCore

/// Einstellungen (sheet): the single place to edit `worker.env` / `config.json`, behaviour, autostart and repo path.
struct SettingsView: View {
    @Bindable var appState: AppState
    @State private var repoPathText = ""

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                if appState.settingsNeedServiceRestart { restartBanner }
                serverSection
                Divider().overlay(StudioStyle.border)
                fallbackSection
                Divider().overlay(StudioStyle.border)
                behaviourSection
                Divider().overlay(StudioStyle.border)
                repoSection
            }
            .padding(20)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .onAppear { repoPathText = appState.repoPath }
        .onChange(of: appState.repoPath) { _, newValue in repoPathText = newValue }
    }

    // MARK: Restart hint

    private var restartBanner: some View {
        HStack(spacing: 12) {
            Image(systemName: "exclamationmark.arrow.triangle.2.circlepath")
                .font(.title2)
                .foregroundStyle(.orange)
            VStack(alignment: .leading, spacing: 2) {
                Text("Dienste neu starten").font(.headline)
                Text("Die gespeicherte Konfiguration wirkt erst nach einem Neustart von Player und Worker.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 8)
            Button("Jetzt neu starten") { appState.restartServicesAfterSettingsChange() }
                .buttonStyle(.borderedProminent)
                .tint(.orange)
                .disabled(!appState.serviceActionsInProgress.isEmpty)
        }
        .padding(14)
        .background(RoundedRectangle(cornerRadius: 10).fill(Color.orange.opacity(0.14)))
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Color.orange.opacity(0.45), lineWidth: 1))
    }

    // MARK: Server & worker

    private var serverSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                sectionHeader("Server & Worker")
                if appState.hasUnsavedConfiguration { StatusBadge(text: "Ungespeichert", color: .orange) }
            }
            Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 12, verticalSpacing: 10) {
                GridRow {
                    formLabel("Server-URL")
                    TextField("https://wall.example.org", text: $appState.configurationDraft.serverURL)
                        .textFieldStyle(.roundedBorder)
                }
                GridRow {
                    formLabel("Geräte-Token")
                    SecretTokenField(title: "Geräte-Token", text: $appState.configurationDraft.deviceToken)
                }
                GridRow {
                    formLabel("Medienordner")
                    TextField("~/WallMedia", text: $appState.configurationDraft.mediaDir)
                        .textFieldStyle(.roundedBorder)
                }
                GridRow {
                    formLabel("Encoder")
                    EncoderPicker(selection: $appState.configurationDraft.encoder)
                }
            }
            HStack(spacing: 10) {
                Button("Speichern") { appState.saveConfiguration() }
                    .buttonStyle(.borderedProminent)
                    .keyboardShortcut("s", modifiers: .command)
                    .disabled(!appState.hasUnsavedConfiguration)
                Button("Verwerfen") { appState.discardConfigurationChanges() }
                    .disabled(!appState.hasUnsavedConfiguration)
                Divider().frame(height: 18)
                Button {
                    appState.testServerConnection()
                } label: {
                    Label("Verbindung testen", systemImage: "network")
                }
                .disabled(appState.isTestingConnection)
            }
            ConnectionTestStatus(isTesting: appState.isTestingConnection, result: appState.connectionTestResult)
        }
    }

    // MARK: Local fallback

    private var fallbackSection: some View {
        DisclosureGroup {
            VStack(alignment: .leading, spacing: 12) {
                Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 12, verticalSpacing: 10) {
                    GridRow(alignment: .center) {
                        formLabel("Monitor-Drehung")
                        RotationPickers(rotations: $appState.configurationDraft.rotations)
                    }
                    GridRow {
                        formLabel("FPS")
                        Stepper(value: $appState.configurationDraft.fps, in: 1...60) {
                            Text("\(appState.configurationDraft.fps) fps").monospacedDigit()
                        }
                        .fixedSize()
                    }
                }
                Text("Wird vom Server überschrieben, sobald eine Verbindung besteht.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, 10)
        } label: {
            sectionHeader("Lokaler Fallback")
        }
    }

    private func sectionHeader(_ title: String) -> some View {
        Text(title).font(.headline)
    }

    /// Fixed width so the separate grids line up.
    private func formLabel(_ text: String) -> some View {
        Text(text)
            .font(.callout)
            .foregroundStyle(.secondary)
            .frame(width: 118, alignment: .trailing)
    }

    // MARK: Behaviour & autostart

    private var behaviourSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            sectionHeader("Verhalten & Autostart")
            VStack(alignment: .leading, spacing: 12) {
                Toggle(isOn: Binding(
                    get: { appState.closeWindowMovesToMenuBar },
                    set: { appState.setCloseWindowMovesToMenuBar($0) }
                )) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Beim Fensterschließen in Menubar bleiben")
                        Text("Aus: Schließen beendet die Kontroll-App (Player & Worker laufen weiter).")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                HStack(spacing: 8) {
                    Toggle(isOn: Binding(
                        get: { appState.launchAtLoginInMenuBar },
                        set: { appState.setLaunchInMenuBarAtLogin($0) }
                    )) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Bei Mac-Login in Menubar starten")
                            Text("LaunchAgent \(ControlPaths.controlLabel).plist (--menubar)")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .disabled(appState.isUpdatingAutostart)
                    if appState.isUpdatingAutostart { ProgressView().controlSize(.small) }
                }
            }
            .toggleStyle(.switch)
        }
    }

    // MARK: Repo path

    private var repoSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            sectionHeader("Repository")
            HStack(spacing: 8) {
                TextField("~/Videowand", text: $repoPathText)
                    .textFieldStyle(.roundedBorder)
                    .font(.system(.body, design: .monospaced))
                    .onSubmit(applyRepoPath)
                Button("Übernehmen", action: applyRepoPath)
                    .disabled(repoPathText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                              || repoPathText == appState.repoPath)
                Button {
                    chooseRepoFolder()
                } label: {
                    Label("Wählen …", systemImage: "folder.badge.plus")
                }
            }
            if appState.repoPath.isEmpty {
                Label("Kein Repo-Pfad gesetzt – Installation/Update ist erst danach möglich.",
                      systemImage: "exclamationmark.triangle")
                    .font(.callout)
                    .foregroundStyle(.orange)
            }
        }
    }

    private func applyRepoPath() {
        if !appState.setRepoPath(repoPathText) { repoPathText = appState.repoPath }
    }

    private func chooseRepoFolder() {
        let panel = NSOpenPanel()
        panel.title = "Videowand-Repo auswählen"
        panel.prompt = "Auswählen"
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        if !appState.repoPath.isEmpty {
            panel.directoryURL = URL(fileURLWithPath: appState.repoPath, isDirectory: true)
        }
        guard panel.runModal() == .OK, let url = panel.url else { return }
        if appState.setRepoPath(url.path) { repoPathText = appState.repoPath }
    }
}

// MARK: - Form controls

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
