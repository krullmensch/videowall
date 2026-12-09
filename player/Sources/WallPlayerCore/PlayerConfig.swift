import Foundation

public enum PlayerConfigError: Error, Equatable {
    case invalid(String)
}

public struct PlayerConfig: Codable, Equatable {
    public var mediaDir: String
    public var fallbackFile: String?
    public var fallbackImage: String?
    public var senderNames: [String]
    public var rotations: [Rotation]
    public var fps: Int
    public var statsIntervalSeconds: Int

    public init(
        mediaDir: String,
        fallbackFile: String? = nil,
        fallbackImage: String? = nil,
        senderNames: [String] = ["WALL-1", "WALL-2", "WALL-3"],
        rotations: [Rotation] = [.cw, .cw, .cw],
        fps: Int = 30,
        statsIntervalSeconds: Int = 10
    ) {
        self.mediaDir = mediaDir
        self.fallbackFile = fallbackFile
        self.fallbackImage = fallbackImage
        self.senderNames = senderNames
        self.rotations = rotations
        self.fps = fps
        self.statsIntervalSeconds = statsIntervalSeconds
    }

    private enum CodingKeys: String, CodingKey {
        case mediaDir
        case fallbackFile
        case fallbackImage
        case senderNames
        case rotations
        case fps
        case statsIntervalSeconds
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        mediaDir = try container.decode(String.self, forKey: .mediaDir)
        fallbackFile = try container.decodeIfPresent(String.self, forKey: .fallbackFile)
        fallbackImage = try container.decodeIfPresent(String.self, forKey: .fallbackImage)
        senderNames = try container.decodeIfPresent([String].self, forKey: .senderNames)
            ?? ["WALL-1", "WALL-2", "WALL-3"]
        rotations = try container.decodeIfPresent([Rotation].self, forKey: .rotations)
            ?? [.cw, .cw, .cw]
        fps = try container.decodeIfPresent(Int.self, forKey: .fps) ?? 30
        statsIntervalSeconds = try container.decodeIfPresent(Int.self, forKey: .statsIntervalSeconds) ?? 10

        try validate()
    }

    public static func load(from url: URL) throws -> PlayerConfig {
        let data = try Data(contentsOf: url)
        return try JSONDecoder().decode(PlayerConfig.self, from: data)
    }

    private func validate() throws {
        guard senderNames.count == 3 else {
            throw PlayerConfigError.invalid("senderNames must contain exactly 3 entries")
        }
        guard rotations.count == 3 else {
            throw PlayerConfigError.invalid("rotations must contain exactly 3 entries")
        }
        guard (1...60).contains(fps) else {
            throw PlayerConfigError.invalid("fps must be in 1...60")
        }
    }
}
