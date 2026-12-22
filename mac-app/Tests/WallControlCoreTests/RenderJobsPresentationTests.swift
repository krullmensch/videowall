import XCTest
import WallControlCore

final class RenderJobsPresentationTests: XCTestCase {
    private func queued(_ id: String, kind: RenderJobKind = .beitrag, status: String = "geplant",
                        sofort: Bool = false) -> QueuedRenderJob {
        QueuedRenderJob(id: id, jobType: kind, title: id, status: status, sofortRendern: sofort,
                        progress: nil, error: nil)
    }

    private func completed(_ id: String, ok: Bool = true) -> CompletedRenderJob {
        CompletedRenderJob(id: id, jobType: .beitrag, title: id, finishedAt: nil, ok: ok, error: nil)
    }

    private func worker(isFresh: Bool = true, active: String? = nil, queued: [QueuedRenderJob] = [],
                        failed: [QueuedRenderJob] = [], recent: [CompletedRenderJob] = [],
                        window: String? = nil) -> WorkerTelemetry {
        WorkerTelemetry(serverReachable: true, lastHeartbeatOkAt: nil, lastServerError: nil,
                        activeJobDescription: nil, isFresh: isFresh,
                        activeJob: active.map { ActiveRenderJob(id: $0, jobType: .beitrag, title: $0,
                                                                startedAt: nil, progress: nil) },
                        queuedJobs: queued, failedJobs: failed, recentJobs: recent, renderWindow: window)
    }

    private func freshContent(_ worker: WorkerTelemetry) throws -> RenderJobsContent {
        guard case let .fresh(content) = RenderJobsPresentation.make(from: worker) else {
            XCTFail("expected .fresh"); throw CancellationError()
        }
        return content
    }

    func testScheduleLabel() {
        func label(_ job: QueuedRenderJob, _ window: String? = "01:00–06:00") -> String {
            RenderJobsPresentation.scheduleLabel(for: job, renderWindow: window)
        }
        XCTAssertEqual(label(queued("a", kind: .instagramStory, status: "laeuft", sofort: true)), "Läuft")
        XCTAssertEqual(label(queued("a", kind: .instagramStory, sofort: true)), "Als Nächstes")
        XCTAssertEqual(label(queued("a", sofort: true)), "Sofort")
        XCTAssertEqual(label(queued("a")), "Nachtfenster 01:00–06:00")
        XCTAssertEqual(label(queued("a"), nil), "Nachtfenster")
    }

    func testQueuedDropsActiveJob() throws {
        let content = try freshContent(worker(active: "a", queued: [queued("a"), queued("b")]))
        XCTAssertEqual(content.activeJob?.id, "a")
        XCTAssertEqual(content.queued.map(\.id), ["b"])
    }

    func testRecentDropsFailedIDsAndCapsAtFive() throws {
        let content = try freshContent(worker(
            failed: [queued("f", status: "fehler")],
            recent: [completed("f", ok: false), completed("ok"), completed("old", ok: false),
                     completed("1"), completed("2"), completed("3"), completed("4")]))
        XCTAssertEqual(content.failed.map(\.id), ["f"])
        XCTAssertEqual(content.recent.map(\.id), ["ok", "old", "1", "2", "3"])
    }

    func testStateFollowsWorkerFreshness() {
        XCTAssertEqual(RenderJobsPresentation.make(from: nil), .unavailable)
        guard case let .stale(content) = RenderJobsPresentation.make(from: worker(isFresh: false, active: "a")) else {
            return XCTFail("expected .stale")
        }
        XCTAssertEqual(content.activeJob?.id, "a")
        guard case .fresh = RenderJobsPresentation.make(from: worker()) else { return XCTFail("expected .fresh") }
    }

    func testHasNoOpenJobs() throws {
        XCTAssertTrue(try freshContent(worker(recent: [completed("r")])).hasNoOpenJobs)
        XCTAssertFalse(try freshContent(worker(active: "a")).hasNoOpenJobs)
        XCTAssertFalse(try freshContent(worker(queued: [queued("q")])).hasNoOpenJobs)
        XCTAssertFalse(try freshContent(worker(failed: [queued("f")])).hasNoOpenJobs)
    }
}
