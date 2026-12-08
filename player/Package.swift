// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "WallPlayer",
    platforms: [.macOS(.v14)],
    products: [
        .library(name: "WallPlayerCore", targets: ["WallPlayerCore"]),
        .executable(name: "wall-player", targets: ["wall-player"]),
    ],
    targets: [
        .target(name: "WallPlayerCore"),
        .executableTarget(name: "wall-player", dependencies: ["WallPlayerCore"]),
        .testTarget(name: "WallPlayerCoreTests", dependencies: ["WallPlayerCore"]),
    ]
)
