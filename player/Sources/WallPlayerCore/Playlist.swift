import Foundation

public final class Playlist {
    public private(set) var current: URL?

    private struct PlaylistDocument: Decodable {
        let items: [String]
        let playNow: String?
        let revision: Int
    }

    private struct LoadedPlaylist {
        let items: [String]
        let playNow: String?
        let revision: Int?
    }

    private let config: PlayerConfig
    private let fileManager: FileManager
    private let mediaDirectory: URL
    private let playlistURL: URL
    private var items: [String] = []
    private var nextIndex = 0
    private var pendingPlaylist: LoadedPlaylist?
    private var lastSeenRevision: Int?
    private var pendingPlayNow: String?
    private var hasLoadedValidList = false

    public init(config: PlayerConfig, fileManager: FileManager = .default) {
        self.config = config
        self.fileManager = fileManager
        mediaDirectory = URL(fileURLWithPath: config.mediaDir, isDirectory: true)
        playlistURL = mediaDirectory.appendingPathComponent("playlist.json")
        reload()
    }

    public func reload() {
        guard fileManager.fileExists(atPath: playlistURL.path) else {
            // A file that vanishes after a valid load is most likely being replaced: keep the last list.
            if !hasLoadedValidList {
                pendingPlaylist = LoadedPlaylist(items: [], playNow: nil, revision: nil)
            }
            return
        }

        do {
            let data = try Data(contentsOf: playlistURL)
            let document = try JSONDecoder().decode(PlaylistDocument.self, from: data)
            pendingPlaylist = LoadedPlaylist(
                items: document.items,
                playNow: document.playNow,
                revision: document.revision
            )
            hasLoadedValidList = true
        } catch {
            let message = "Warning: could not reload playlist at \(playlistURL.path): \(error)\n"
            FileHandle.standardError.write(Data(message.utf8))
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
        let currentPath = current?.standardizedFileURL.path
        items = playlist.items
        if let currentPath,
           let index = items.firstIndex(where: { mediaURL(for: $0).standardizedFileURL.path == currentPath }) {
            nextIndex = (index + 1) % max(items.count, 1)
        } else {
            nextIndex = 0
        }

        if let revision = playlist.revision {
            if revision != lastSeenRevision {
                pendingPlayNow = playlist.playNow
            } else {
                pendingPlayNow = nil
            }
            lastSeenRevision = revision
        } else {
            pendingPlayNow = nil
        }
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
        nextIndex = (index + 1) % items.count
        return url
    }

    private func mediaURL(for item: String) -> URL {
        mediaDirectory.appendingPathComponent(item)
    }

    private func fallbackURL() -> URL? {
        guard let fallbackFile = config.fallbackFile else { return nil }
        let candidate: URL
        if (fallbackFile as NSString).isAbsolutePath {
            candidate = URL(fileURLWithPath: fallbackFile)
        } else {
            candidate = mediaDirectory.appendingPathComponent(fallbackFile)
        }
        return isPlayable(candidate) ? candidate : nil
    }

    private func isPlayable(_ url: URL) -> Bool {
        guard let attributes = try? fileManager.attributesOfItem(atPath: url.path),
              let size = attributes[.size] as? NSNumber else {
            return false
        }
        return size.intValue > 0
    }
}
