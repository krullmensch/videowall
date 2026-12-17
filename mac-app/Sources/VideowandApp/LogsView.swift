import SwiftUI
import WallControlCore

/// Full-height log area (spec §7): 2-level feed with filters, search, auto-scroll and diagnostics actions.
struct LogsView: View {
    let appState: AppState

    var body: some View {
        LogFeedPanel(appState: appState, initialSource: .all, showsActions: true)
            .padding(20)
    }
}

// MARK: - Shared log feed (LogsView + InstallerView)

enum LogDetailLevel: String, CaseIterable, Identifiable {
    case compact, detail

    var id: String { rawValue }
    var title: String { self == .compact ? "Kompakt" : "Detail" }
}

enum LogSourceFilter: String, CaseIterable, Identifiable {
    case all, installer, player, worker

    var id: String { rawValue }

    var title: String {
        switch self {
        case .all: return "Alle"
        case .installer: return "Installer"
        case .player: return "Player"
        case .worker: return "Worker"
        }
    }

    /// `.system` (connection tests, app events) is shown together with the installer.
    func matches(_ source: LogSource) -> Bool {
        switch self {
        case .all: return true
        case .installer: return source == .installer || source == .system
        case .player: return source == .player
        case .worker: return source == .worker
        }
    }

    /// The log file "Im Finder öffnen" reveals.
    var logSource: LogSource? {
        switch self {
        case .all, .installer: return nil
        case .player: return .player
        case .worker: return .worker
        }
    }
}

enum LogFilter {
    static func apply(_ entries: [LogEntry], source: LogSourceFilter, query: String) -> [LogEntry] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if source == .all, needle.isEmpty { return entries }
        return entries.filter { entry in
            source.matches(entry.source)
                && (needle.isEmpty || entry.message.localizedCaseInsensitiveContains(needle))
        }
    }
}

/// Filter bar + feed. Used full-size in `LogsView` and with a fixed height inside `InstallerView`.
struct LogFeedPanel: View {
    let appState: AppState
    var showsActions: Bool
    var feedHeight: CGFloat?

    @State private var level: LogDetailLevel = .compact
    @State private var source: LogSourceFilter
    @State private var query = ""
    @State private var autoScroll = true
    @State private var copiedDiagnostics = false

    init(appState: AppState, initialSource: LogSourceFilter, showsActions: Bool, feedHeight: CGFloat? = nil) {
        self.appState = appState
        self.showsActions = showsActions
        self.feedHeight = feedHeight
        _source = State(initialValue: initialSource)
    }

    var body: some View {
        let base = level == .compact ? appState.compactLogs : appState.rawLogs
        let entries = LogFilter.apply(base, source: source, query: query)
        VStack(alignment: .leading, spacing: 10) {
            controls
            LogFeedView(entries: entries, detail: level == .detail, autoScroll: $autoScroll)
                .frame(height: feedHeight)
                .frame(maxHeight: feedHeight == nil ? .infinity : nil)
            footer(shown: entries.count, total: base.count)
        }
    }

    /// One row when there is room, otherwise filters and actions on two rows (installer card, narrow windows).
    private var controls: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 10) {
                filterControls
                Spacer(minLength: 4)
                actionControls
            }
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 10) { filterControls }
                HStack(spacing: 10) {
                    actionControls
                    Spacer(minLength: 0)
                }
            }
        }
        .controlSize(.small)
    }

    @ViewBuilder
    private var filterControls: some View {
        Picker("Ansicht", selection: $level) {
            ForEach(LogDetailLevel.allCases) { Text($0.title).tag($0) }
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        .fixedSize()

        Picker("Quelle", selection: $source) {
            ForEach(LogSourceFilter.allCases) { Text($0.title).tag($0) }
        }
        .labelsHidden()
        .fixedSize()

        HStack(spacing: 4) {
            Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
            TextField("Suchen", text: $query)
                .textFieldStyle(.plain)
            if !query.isEmpty {
                Button { query = "" } label: { Image(systemName: "xmark.circle.fill") }
                    .buttonStyle(.borderless)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(RoundedRectangle(cornerRadius: 6).fill(StudioStyle.insetBackground))
        .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(StudioStyle.border, lineWidth: 1))
        .frame(minWidth: 120, maxWidth: 260)
    }

    @ViewBuilder
    private var actionControls: some View {
        Toggle(isOn: $autoScroll) {
            Label("Auto-Scroll", systemImage: "arrow.down.to.line")
        }
        .toggleStyle(.button)
        .help("Folgt neuen Zeilen; pausiert beim Hochscrollen")

        if showsActions {
            Button {
                appState.copyDiagnosticsToClipboard()
                copiedDiagnostics = true
                Task {
                    try? await Task.sleep(nanoseconds: 1_800_000_000)
                    copiedDiagnostics = false
                }
            } label: {
                Label(copiedDiagnostics ? "Kopiert" : "Diagnose kopieren",
                      systemImage: copiedDiagnostics ? "checkmark" : "doc.on.clipboard")
            }
            .help("Systeminfos und Detail-Log (Token-redigiert) in die Zwischenablage")
            Button {
                appState.openLogsInFinder(source.logSource)
            } label: {
                Label("Im Finder öffnen", systemImage: "folder")
            }
        }
    }

    private func footer(shown: Int, total: Int) -> some View {
        HStack(spacing: 6) {
            Text(shown == total ? "\(total) Zeilen" : "\(shown) von \(total) Zeilen")
                .monospacedDigit()
            if level == .detail, total >= LogEngine.maxRawEntries {
                Text("· begrenzt auf die letzten \(LogEngine.maxRawEntries.formatted()) Zeilen")
            }
            Spacer()
            if !autoScroll {
                Text("Auto-Scroll pausiert").foregroundStyle(.orange)
            }
        }
        .font(.caption)
        .foregroundStyle(.secondary)
    }
}

/// Lazily rendered log lines with bottom-following auto-scroll.
/// Uses `onScrollGeometryChange` on macOS 15+ and a `GeometryReader` + `PreferenceKey` fallback on macOS 14
/// so scrolling up pauses auto-scroll (and scrolling back to the bottom resumes it) on every target OS.
struct LogFeedView: View {
    let entries: [LogEntry]
    let detail: Bool
    @Binding var autoScroll: Bool
    @State private var lastScrollMetrics: ScrollMetrics?

    private static let bottomID = "log-feed-bottom"
    private static let scrollSpace = "videowand.logFeed.scroll"

    var body: some View {
        ScrollViewReader { proxy in
            scrollContainer
                .background(RoundedRectangle(cornerRadius: 8).fill(StudioStyle.insetBackground))
                .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(StudioStyle.border, lineWidth: 1))
                .clipShape(RoundedRectangle(cornerRadius: 8))
                .onAppear { scrollToBottom(proxy, animated: false) }
                .onChange(of: entries.last?.id) {
                    if autoScroll { scrollToBottom(proxy, animated: false) }
                }
                .onChange(of: detail) {
                    if autoScroll { scrollToBottom(proxy, animated: false) }
                }
                .onChange(of: autoScroll) { _, enabled in
                    if enabled { scrollToBottom(proxy, animated: true) }
                }
        }
    }

    @ViewBuilder
    private var scrollContainer: some View {
        if #available(macOS 15.0, *) {
            ScrollView {
                logStack
            }
            .onScrollGeometryChange(for: ScrollMetrics.self) { geometry in
                ScrollMetrics.make(offset: geometry.contentOffset.y,
                                   contentHeight: geometry.contentSize.height,
                                   containerHeight: geometry.containerSize.height)
            } action: { old, new in
                ScrollMetrics.applyTransition(from: old, to: new, autoScroll: &autoScroll)
            }
        } else {
            GeometryReader { outer in
                ScrollView {
                    logStack
                        .background(
                            GeometryReader { inner in
                                let frame = inner.frame(in: .named(Self.scrollSpace))
                                Color.clear.preference(
                                    key: ScrollMetricsPreferenceKey.self,
                                    value: ScrollMetrics.make(
                                        offset: -frame.minY,
                                        contentHeight: frame.height,
                                        containerHeight: outer.size.height
                                    )
                                )
                            }
                        )
                }
                .coordinateSpace(name: Self.scrollSpace)
                .onPreferenceChange(ScrollMetricsPreferenceKey.self) { metrics in
                    guard let metrics else { return }
                    if let previous = lastScrollMetrics {
                        ScrollMetrics.applyTransition(from: previous, to: metrics, autoScroll: &autoScroll)
                    }
                    lastScrollMetrics = metrics
                }
            }
        }
    }

    private var logStack: some View {
        LazyVStack(alignment: .leading, spacing: detail ? 0 : 2) {
            if entries.isEmpty {
                Text("Keine Log-Einträge")
                    .font(.callout)
                    .foregroundStyle(.tertiary)
                    .frame(maxWidth: .infinity, alignment: .center)
                    .padding(.vertical, 24)
            }
            ForEach(entries) { entry in
                if detail { LogRawRow(entry: entry) } else { LogCompactRow(entry: entry) }
            }
            Color.clear.frame(height: 1).id(Self.bottomID)
        }
        .padding(.vertical, 6)
        .padding(.horizontal, 8)
    }

    private func scrollToBottom(_ proxy: ScrollViewProxy, animated: Bool) {
        if animated {
            withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo(Self.bottomID, anchor: .bottom) }
        } else {
            proxy.scrollTo(Self.bottomID, anchor: .bottom)
        }
    }
}

private struct ScrollMetrics: Equatable, Sendable {
    let offset: CGFloat
    let contentHeight: CGFloat
    let atBottom: Bool

    static func make(offset: CGFloat, contentHeight: CGFloat, containerHeight: CGFloat) -> ScrollMetrics {
        let roundedOffset = offset.rounded()
        let roundedContentHeight = contentHeight.rounded()
        let maxOffset = max(0, roundedContentHeight - containerHeight.rounded())
        return ScrollMetrics(
            offset: roundedOffset,
            contentHeight: roundedContentHeight,
            atBottom: roundedOffset >= maxOffset - 24
        )
    }

    /// Only offset changes with unchanged content height count as user scrolling, so appended lines never pause it.
    static func applyTransition(from old: ScrollMetrics, to new: ScrollMetrics, autoScroll: inout Bool) {
        guard abs(new.contentHeight - old.contentHeight) < 0.5 else { return }
        if autoScroll, new.offset < old.offset - 0.5, !new.atBottom {
            autoScroll = false
        } else if !autoScroll, new.offset > old.offset + 0.5, new.atBottom, !old.atBottom {
            autoScroll = true
        }
    }
}

private struct ScrollMetricsPreferenceKey: PreferenceKey {
    static let defaultValue: ScrollMetrics? = nil
    static func reduce(value: inout ScrollMetrics?, nextValue: () -> ScrollMetrics?) {
        if let next = nextValue() { value = next }
    }
}

// MARK: - Rows

private enum LogStyle {
    static let time = Date.FormatStyle.dateTime.hour(.twoDigits(amPM: .omitted)).minute(.twoDigits).second(.twoDigits)

    static func color(_ level: LogLevel) -> Color {
        switch level {
        case .info: return .accentColor
        case .warning: return .orange
        case .error: return .red
        case .raw: return .secondary
        }
    }

    static func icon(_ level: LogLevel) -> String {
        switch level {
        case .info: return "info.circle.fill"
        case .warning: return "exclamationmark.triangle.fill"
        case .error: return "xmark.octagon.fill"
        case .raw: return "chevron.right"
        }
    }

    static func sourceTitle(_ source: LogSource) -> String {
        switch source {
        case .installer: return "Installer"
        case .player: return "Player"
        case .worker: return "Worker"
        case .system: return "App"
        }
    }
}

private struct LogCompactRow: View {
    let entry: LogEntry

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(entry.timestamp, format: LogStyle.time)
                .font(.system(.caption, design: .monospaced))
                .foregroundStyle(.tertiary)
            Image(systemName: LogStyle.icon(entry.level))
                .font(.caption)
                .foregroundStyle(LogStyle.color(entry.level))
                .frame(width: 14)
            Text(LogStyle.sourceTitle(entry.source))
                .font(.caption2.weight(.semibold))
                .foregroundStyle(.secondary)
                .padding(.horizontal, 5)
                .padding(.vertical, 1)
                .background(Capsule().fill(Color.white.opacity(0.07)))
                .frame(width: 66, alignment: .leading)
            Text(entry.message)
                .font(.callout)
                .foregroundStyle(entry.level == .error ? Color.red : entry.level == .warning ? Color.orange : Color.primary)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.vertical, 2)
    }
}

private struct LogRawRow: View {
    let entry: LogEntry

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(entry.timestamp, format: LogStyle.time)
                .foregroundStyle(.tertiary)
            Text(LogStyle.sourceTitle(entry.source).lowercased())
                .foregroundStyle(.secondary)
                .frame(width: 64, alignment: .leading)
            if entry.level != .raw && entry.level != .info {
                Circle().fill(LogStyle.color(entry.level)).frame(width: 6, height: 6)
            }
            Text(entry.message)
                .foregroundStyle(entry.level == .raw || entry.level == .info ? Color.primary.opacity(0.88)
                                 : LogStyle.color(entry.level))
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
        }
        .font(.system(.caption, design: .monospaced))
        .padding(.vertical, 1)
    }
}
