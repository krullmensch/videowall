import AppKit
import Foundation
import WallPlayerCore
#if WALL_PLAYER_NDI
import WallPlayerNDI
#endif

// wall-player --config <path>
// Plays <mediaDir>/playlist.json on the three-monitor wall and prints one JSON stats line every
// statsIntervalSeconds to stdout. SIGTERM/SIGINT stop playback cleanly with exit status 0.

func fail(_ message: String, status: Int32) -> Never {
    FileHandle.standardError.write(Data("wall-player: \(message)\n".utf8))
    exit(status)
}

func configPath(from arguments: [String]) -> String {
    let usage = "usage: wall-player --config <path>"
    guard arguments.count == 3, arguments[1] == "--config" else {
        if arguments.contains("--help") || arguments.contains("-h") {
            print(usage)
            exit(0)
        }
        fail(usage, status: 64)  // EX_USAGE
    }
    return arguments[2]
}

// Only set when `simulation` is on; the NDI path never touches AppKit.
var simulationWindow: SimulationWindow?

func makeSink(config: PlayerConfig, slicer: FrameSlicer) -> FrameSink {
    #if WALL_PLAYER_NDI
    let ndiAvailable = true
    #else
    let ndiAvailable = false
    #endif

    switch SinkKind.select(simulation: config.simulation, ndiAvailable: ndiAvailable) {
    case .simulation:
        FileHandle.standardError.write(Data(
            "wall-player: SIMULATION, frames are shown in a window, no NDI output\n".utf8
        ))
        let window = SimulationWindow()
        simulationWindow = window
        return SimulationSink(rotations: { slicer.currentRotations }, present: window.show)
    case .ndi:
        #if WALL_PLAYER_NDI
        do {
            return try NDISink(names: config.senderNames)
        } catch {
            fail("could not create NDI senders \(config.senderNames): \(error)", status: 69)  // EX_UNAVAILABLE
        }
        #endif
    case .null:
        break
    }
    FileHandle.standardError.write(Data(
        "wall-player: WARNING built without NDI SDK, frames are discarded (NullSink)\n".utf8
    ))
    return NullSink()
}

let timestampFormatter: ISO8601DateFormatter = {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime]
    return formatter
}()

func statsLine(_ stats: Stats) -> String {
    let record: [String: Any] = [
        "t": timestampFormatter.string(from: Date()),
        "sent": stats.sent,
        "repeated": stats.repeated,
        "skippedFiles": stats.skippedFiles,
        "blackFrames": stats.blackFrames,
        // Max within this stats interval, so a slow start does not mask later measurements.
        "maxSliceMs": NSDecimalNumber(string: String(format: "%.2f", stats.intervalMaxSliceMillis)),
        "current": stats.currentFile.map { $0 as Any } ?? NSNull(),
    ]
    let data = (try? JSONSerialization.data(withJSONObject: record, options: [.sortedKeys])) ?? Data("{}".utf8)
    return String(decoding: data, as: UTF8.self)
}

func writeAtomic(_ data: Data, to destination: URL) {
    let tempURL = destination.appendingPathExtension("tmp")
    do {
        try data.write(to: tempURL)
        if rename(tempURL.path, destination.path) != 0 {
            try? FileManager.default.removeItem(at: tempURL)
        }
    } catch {
        try? FileManager.default.removeItem(at: tempURL)
    }
}

func writePlayerStatus(mediaDir: String, stats: Stats, sinkKind: SinkKind, previewJPEG: Data?) {
    let mediaURL = URL(fileURLWithPath: mediaDir, isDirectory: true)
    let position = stats.positionSeconds.isFinite ? stats.positionSeconds : 0
    let status: [String: Any] = [
        "updatedAt": timestampFormatter.string(from: Date()),
        "currentFile": stats.currentFile.map { $0 as Any } ?? NSNull(),
        "positionSeconds": position,
        "ndiActive": stats.ndiActive,
        "calibrationActive": stats.calibrationActive,
        "sent": stats.sent,
        "repeated": stats.repeated,
        "skippedFiles": stats.skippedFiles,
        "blackFrames": stats.blackFrames,
        "sinkKind": sinkKind.rawValue,
    ]
    if let jsonData = try? JSONSerialization.data(withJSONObject: status, options: [.sortedKeys]) {
        writeAtomic(jsonData, to: mediaURL.appendingPathComponent(".player-status.json"))
    }
    if let previewJPEG {
        writeAtomic(previewJPEG, to: mediaURL.appendingPathComponent(".player-preview.jpg"))
    }
}

// Line-buffer stdout so stats appear promptly in the launchd log file.
setvbuf(stdout, nil, _IOLBF, 0)

let path = configPath(from: CommandLine.arguments)
let config: PlayerConfig
do {
    config = try PlayerConfig.load(from: URL(fileURLWithPath: path))
} catch {
    fail("could not load config \(path): \(error)", status: 78)  // EX_CONFIG
}

let slicer = FrameSlicer(rotations: config.rotations)
let sink = makeSink(config: config, slicer: slicer)
let engine = PlaybackEngine(
    config: config,
    playlist: Playlist(config: config),
    slicer: slicer,
    sink: sink
)

// Status without preview image on every switch, so the worker can report it within a second.
// `engine.stats` leaves the interval values to the stats timer.
engine.onItemChange = {
    DispatchQueue.main.async {
        writePlayerStatus(mediaDir: config.mediaDir, stats: engine.stats, sinkKind: sink.kind, previewJPEG: nil)
    }
}

let statsTimer = DispatchSource.makeTimerSource(queue: .main)
let interval = DispatchTimeInterval.seconds(max(1, config.statsIntervalSeconds))
statsTimer.schedule(deadline: .now() + interval, repeating: interval)
statsTimer.setEventHandler {
    let stats = engine.reportStats()
    print(statsLine(stats))
    writePlayerStatus(mediaDir: config.mediaDir, stats: stats, sinkKind: sink.kind,
                      previewJPEG: engine.capturePreviewJPEG())
}

var signalSources: [DispatchSourceSignal] = []
for signalNumber in [SIGTERM, SIGINT] {
    signal(signalNumber, SIG_IGN)
    let source = DispatchSource.makeSignalSource(signal: signalNumber, queue: .main)
    source.setEventHandler {
        statsTimer.cancel()
        engine.stop()
        var finalStats = engine.reportStats()
        finalStats.ndiActive = false
        print(statsLine(finalStats))
        writePlayerStatus(mediaDir: config.mediaDir, stats: finalStats, sinkKind: sink.kind, previewJPEG: nil)
        FileHandle.standardError.write(Data("wall-player: stopped\n".utf8))
        exit(0)
    }
    source.resume()
    signalSources.append(source)
}

FileHandle.standardError.write(Data(
    "wall-player: starting, mediaDir=\(config.mediaDir), senders=\(config.senderNames), fps=\(config.fps)\n".utf8
))
engine.start()
statsTimer.resume()
if simulationWindow != nil {
    NSApplication.shared.run()  // window events; signals and timers still arrive on the main queue
} else {
    RunLoop.main.run()
}
