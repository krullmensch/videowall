import Foundation

public struct CalibrationConfig: Codable, Equatable, Sendable {
    public let active: Bool
    public let bezelPx: Int

    public init(active: Bool, bezelPx: Int) {
        self.active = active
        self.bezelPx = bezelPx
    }
}

public final class Playlist {
    public private(set) var current: URL?
    public private(set) var dynamicRotations: [Rotation]?
    public private(set) var dynamicFps: Int?
    public private(set) var calibration = CalibrationConfig(active: false, bezelPx: 99)
    /// Runtime progress bar on the wall (`laufzeitbalken`); on when the field is missing.
    public private(set) var progressBarEnabled = true

    private struct PlaylistDocument: Decodable {
        let items: [String]
        let playNow: String?
        let playNowRevision: Int?
        let revision: Int
        let fallback: String?
        let fallbackSpecified: Bool
        let rotations: [Rotation]?
        let fps: Int?
        let calibration: CalibrationConfig?
        let progressBarEnabled: Bool?

        private enum CodingKeys: String, CodingKey {
            case items
            case playNow
            case playNowRevision
            case revision
            case fallback
            case rotations
            case fps
            case calibration
            case progressBarEnabled = "laufzeitbalken"
        }

        init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            items = try container.decode([String].self, forKey: .items)
            playNow = try container.decodeIfPresent(String.self, forKey: .playNow)
            playNowRevision = try container.decodeIfPresent(Int.self, forKey: .playNowRevision)
            revision = try container.decode(Int.self, forKey: .revision)
            fallbackSpecified = container.contains(.fallback)
            fallback = try container.decodeIfPresent(String.self, forKey: .fallback)
            rotations = try container.decodeIfPresent([Rotation].self, forKey: .rotations)
            fps = try container.decodeIfPresent(Int.self, forKey: .fps)
            calibration = try container.decodeIfPresent(CalibrationConfig.self, forKey: .calibration)
            progressBarEnabled = try container.decodeIfPresent(Bool.self, forKey: .progressBarEnabled)
        }
    }

    private struct LoadedPlaylist {
        let items: [String]
        let playNow: String?
        /// Identifies the play-now command; `revision` for servers that do not send `playNowRevision`.
        let playNowKey: Int?
        let fallback: String?
        let fallbackSpecified: Bool
    }

    private let config: PlayerConfig
    private let fileManager: FileManager
    private let mediaDirectory: URL
    private let playlistURL: URL
    private var items: [String] = []
    private var nextIndex = 0
    private var lastSelectedIndex: Int?
    private var pendingPlaylist: LoadedPlaylist?
    private var lastSeenPlayNowKey: Int?
    private var pendingPlayNow: String?
    private var hasLoadedValidList = false
    private var dynamicFallbackFile: String?
    private var hasDynamicFallbackOverride = false
    private var lastFileSignature: String?

    public init(config: PlayerConfig, fileManager: FileManager = .default) {
        self.config = config
        self.fileManager = fileManager
        mediaDirectory = URL(fileURLWithPath: config.mediaDir, isDirectory: true)
        playlistURL = mediaDirectory.appendingPathComponent("playlist.json")
        reload()
    }

    public var hasImmediatePlayNow: Bool {
        guard let pending = pendingPlaylist,
              let playNow = pending.playNow,
              pending.playNowKey != lastSeenPlayNowKey else {
            return false
        }
        return isPlayable(mediaURL(for: playNow))
    }

    @discardableResult
    public func reloadIfChanged() -> Bool {
        let signature = fileSignature()
        guard signature != lastFileSignature else { return false }
        return performReload(signature: signature)
    }

    public func reload() {
        _ = performReload(signature: fileSignature())
    }

    private func performReload(signature: String?) -> Bool {
        guard fileManager.fileExists(atPath: playlistURL.path) else {
            lastFileSignature = nil
            // A file that vanishes after a valid load is most likely being replaced: keep the last list.
            if !hasLoadedValidList {
                pendingPlaylist = LoadedPlaylist(
                    items: [],
                    playNow: nil,
                    playNowKey: nil,
                    fallback: nil,
                    fallbackSpecified: false
                )
            }
            return false
        }

        do {
            let data = try Data(contentsOf: playlistURL)
            let document = try JSONDecoder().decode(PlaylistDocument.self, from: data)
            lastFileSignature = signature ?? fileSignature()
            pendingPlaylist = LoadedPlaylist(
                items: document.items,
                playNow: document.playNow,
                playNowKey: document.playNowRevision ?? document.revision,
                fallback: document.fallback,
                fallbackSpecified: document.fallbackSpecified
            )
            if let rotations = document.rotations, rotations.count == WallGeometry.monitorCount {
                dynamicRotations = rotations
            } else {
                dynamicRotations = nil
            }
            if let fps = document.fps, (1...60).contains(fps) {
                dynamicFps = fps
            } else {
                dynamicFps = nil
            }
            calibration = document.calibration ?? CalibrationConfig(active: false, bezelPx: 99)
            progressBarEnabled = document.progressBarEnabled ?? true
            hasDynamicFallbackOverride = document.fallbackSpecified
            dynamicFallbackFile = document.fallback
            hasLoadedValidList = true
            return true
        } catch {
            let message = "Warning: could not reload playlist at \(playlistURL.path): \(error)\n"
            FileHandle.standardError.write(Data(message.utf8))
            return false
        }
    }

    public func next() -> URL? {
        if let pendingPlaylist {
            apply(pendingPlaylist)
            self.pendingPlaylist = nil
        }

        if !items.isEmpty {
            if let playNow = pendingPlayNowPath() {
                return select(itemAt: playNow)
            }

            let start = nextIndex % items.count
            for offset in 0..<items.count {
                let index = (start + offset) % items.count
                let url = mediaURL(for: items[index])
                if isPlayable(url) {
                    return select(itemAt: index)
                }
            }
        }

        let fallback = fallbackURL()
        current = fallback
        return fallback
    }

    private func apply(_ playlist: LoadedPlaylist) {
        let oldItems = items
        let currentName = current?.lastPathComponent
        items = playlist.items

        if items.isEmpty {
            nextIndex = 0
            lastSelectedIndex = nil
        } else if let currentName,
                  let matchIndex = nearestIndex(of: currentName, in: items, near: lastSelectedIndex) {
            lastSelectedIndex = matchIndex
            nextIndex = (matchIndex + 1) % items.count
        } else {
            // Current item vanished (e.g. an expired story or a swapped hash): continue with the
            // first old successor that still exists instead of jumping back to the start.
            let scanStart = lastSelectedIndex.map { $0 + 1 } ?? nextIndex
            nextIndex = successorIndex(oldItems: oldItems, scanStart: scanStart, newItems: items)
            lastSelectedIndex = nil
        }

        if let playNowKey = playlist.playNowKey {
            if playNowKey != lastSeenPlayNowKey {
                pendingPlayNow = playlist.playNow
            } else {
                pendingPlayNow = nil
            }
            lastSeenPlayNowKey = playNowKey
        } else {
            pendingPlayNow = nil
        }

        hasDynamicFallbackOverride = playlist.fallbackSpecified
        dynamicFallbackFile = playlist.fallback
    }

    private func pendingPlayNowPath() -> Int? {
        guard let pendingPlayNow else { return nil }
        self.pendingPlayNow = nil

        guard let index = items.firstIndex(of: pendingPlayNow), isPlayable(mediaURL(for: pendingPlayNow)) else {
            return nil
        }
        return index
    }

    private func select(itemAt index: Int) -> URL {
        let url = mediaURL(for: items[index])
        current = url
        lastSelectedIndex = index
        nextIndex = (index + 1) % items.count
        return url
    }

    /// Index of `name` in `list` closest to `target` (ties resolve to the smaller index).
    private func nearestIndex(of name: String, in list: [String], near target: Int?) -> Int? {
        let anchor = target ?? 0
        var best: Int?
        for (index, item) in list.enumerated() where item == name {
            if let current = best {
                if abs(index - anchor) < abs(current - anchor) {
                    best = index
                }
            } else {
                best = index
            }
        }
        return best
    }

    /// Walks `oldItems` cyclically from `scanStart` and returns the position in `newItems`
    /// of the first old entry that is still present, or 0 if none survived.
    private func successorIndex(oldItems: [String], scanStart: Int, newItems: [String]) -> Int {
        guard !oldItems.isEmpty, !newItems.isEmpty else { return 0 }
        let start = scanStart % oldItems.count
        for offset in 0..<oldItems.count {
            let oldIndex = (start + offset) % oldItems.count
            let candidate = oldItems[oldIndex]
            if let match = nearestIndex(of: candidate, in: newItems, near: min(oldIndex, newItems.count - 1)) {
                return match
            }
        }
        return 0
    }

    private func mediaURL(for item: String) -> URL {
        mediaDirectory.appendingPathComponent(item)
    }

    private func fallbackURL() -> URL? {
        let configured = hasDynamicFallbackOverride ? dynamicFallbackFile : config.fallbackFile
        guard let fallbackFile = configured, !fallbackFile.isEmpty else { return nil }
        let candidate: URL
        if (fallbackFile as NSString).isAbsolutePath {
            candidate = URL(fileURLWithPath: fallbackFile)
        } else {
            candidate = mediaDirectory.appendingPathComponent(fallbackFile)
        }
        return isPlayable(candidate) ? candidate : nil
    }

    private func fileSignature() -> String? {
        guard let attributes = try? fileManager.attributesOfItem(atPath: playlistURL.path) else {
            return nil
        }
        let size = (attributes[.size] as? NSNumber)?.int64Value ?? -1
        let modified = (attributes[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0
        let fileNumber = (attributes[.systemFileNumber] as? NSNumber)?.uint64Value ?? 0
        return "\(size)|\(modified)|\(fileNumber)"
    }

    private func isPlayable(_ url: URL) -> Bool {
        guard let attributes = try? fileManager.attributesOfItem(atPath: url.path),
              let size = attributes[.size] as? NSNumber else {
            return false
        }
        return size.intValue > 0
    }
}
