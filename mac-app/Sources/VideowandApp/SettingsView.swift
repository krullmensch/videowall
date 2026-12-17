import AppKit
import SwiftUI
import WallControlCore

/// Einstellungen: `worker.env` / `config.json`, behaviour & autostart, repo path.
struct SettingsView: View {
    @Bindable var appState: AppState
    @State private var repoPathText = ""

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if appState.settingsNeedServiceRestart { restartBanner }
                configurationCard
                behaviourCard
                repoCard
            }
            .padding(20)
            .frame(maxWidth: 900, alignment: .leading)
            .frame(maxWidth: .infinity)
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

    // MARK: Configuration

    private var configurationCard: some View {
        StudioCard(title: "Geräte-Konfiguration", systemImage: "slider.horizontal.3",
                   subtitle: "worker.env · config.json") {
            if appState.hasUnsavedConfiguration {
                StatusBadge(text: "Ungespeichert", color: .orange)
            }
        } content: {
            sectionHeader("Server (worker.env)")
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
            sectionHeader("Player (config.json)")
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
                ConnectionTestStatus(isTesting: appState.isTestingConnection, result: appState.connectionTestResult)
                Spacer(minLength: 0)
            }
            .padding(.top, 4)
        }
    }

    private func sectionHeader(_ title: String) -> some View {
        Text(title)
            .font(.caption.weight(.semibold))
            .foregroundStyle(.tertiary)
            .textCase(.uppercase)
            .padding(.top, 4)
    }

    /// Fixed width so the separate grids line up.
    private func formLabel(_ text: String) -> some View {
        Text(text)
            .font(.callout)
            .foregroundStyle(.secondary)
            .frame(width: 118, alignment: .trailing)
    }

    // MARK: Behaviour & autostart

    private var behaviourCard: some View {
        StudioCard(title: "Verhalten & Autostart", systemImage: "menubar.rectangle") {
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

    private var repoCard: some View {
        StudioCard(title: "Repo-Pfad", systemImage: "folder",
                   subtitle: "Videowand-Repository für Installation & Update") {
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
