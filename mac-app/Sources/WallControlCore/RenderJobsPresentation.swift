/// Deduplicated render job lists of one worker status.
public struct RenderJobsContent: Equatable, Sendable {
    public let activeJob: ActiveRenderJob?
    public let queued: [QueuedRenderJob]
    public let failed: [QueuedRenderJob]
    public let recent: [CompletedRenderJob]
    public let renderWindow: String?

    public var hasNoOpenJobs: Bool { activeJob == nil && queued.isEmpty && failed.isEmpty }
}

/// What the render jobs section may claim, depending on how current the worker status is.
public enum RenderJobsPresentation: Equatable, Sendable {
    public static let recentLimit = 5

    case unavailable
    case stale(RenderJobsContent)
    case fresh(RenderJobsContent)

    public static func make(from worker: WorkerTelemetry?) -> RenderJobsPresentation {
        guard let worker else { return .unavailable }
        let failedIDs = Set(worker.failedJobs.map(\.id))
        let content = RenderJobsContent(
            activeJob: worker.activeJob,
            queued: worker.queuedJobs.filter { $0.id != worker.activeJob?.id },
            failed: worker.failedJobs,
            recent: Array(worker.recentJobs.filter { !failedIDs.contains($0.id) }.prefix(recentLimit)),
            renderWindow: worker.renderWindow)
        return worker.isFresh ? .fresh(content) : .stale(content)
    }

    /// Stories render first and ignore the night window.
    public static func scheduleLabel(for job: QueuedRenderJob, renderWindow: String?) -> String {
        if job.status == "laeuft" { return "Läuft" }
        if job.jobType == .instagramStory { return "Als Nächstes" }
        if job.sofortRendern { return "Sofort" }
        return renderWindow.map { "Nachtfenster \($0)" } ?? "Nachtfenster"
    }
}
