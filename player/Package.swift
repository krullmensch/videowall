// swift-tools-version:5.9
import Foundation
import PackageDescription

let ndiDir = ProcessInfo.processInfo.environment["NDI_SDK_DIR"] ?? "/Library/NDI SDK for Apple"
let hasNDI = FileManager.default.fileExists(atPath: ndiDir + "/include/Processing.NDI.Lib.h")

var products: [Product] = [
    .library(name: "WallPlayerCore", targets: ["WallPlayerCore"]),
    .executable(name: "wall-player", targets: ["wall-player"]),
]
var executableDependencies: [Target.Dependency] = ["WallPlayerCore"]
var targets: [Target] = [
    .target(name: "WallPlayerCore"),
    .testTarget(name: "WallPlayerCoreTests", dependencies: ["WallPlayerCore"], exclude: ["Fixtures"]),
]

if hasNDI {
    products.append(.library(name: "WallPlayerNDI", targets: ["WallPlayerNDI"]))
    executableDependencies.append("WallPlayerNDI")
    targets.append(.target(
        name: "CNDI",
        cSettings: [.unsafeFlags(["-I", ndiDir + "/include"])],
        linkerSettings: [
            .unsafeFlags(["-L", ndiDir + "/lib/macOS", "-Xlinker", "-rpath", "-Xlinker", ndiDir + "/lib/macOS"]),
            .linkedLibrary("ndi"),
        ]
    ))
    targets.append(.target(name: "WallPlayerNDI", dependencies: ["CNDI", "WallPlayerCore"],
                           swiftSettings: [.unsafeFlags(["-Xcc", "-I" + ndiDir + "/include"])]))
    targets.append(.testTarget(name: "WallPlayerNDITests", dependencies: ["WallPlayerNDI", "CNDI", "WallPlayerCore"],
                               swiftSettings: [.unsafeFlags(["-Xcc", "-I" + ndiDir + "/include"])]))
}

// A compile-time define instead of `canImport`, which can pick up stale NDI modules from .build.
targets.append(.executableTarget(
    name: "wall-player",
    dependencies: executableDependencies,
    // Importing WallPlayerNDI loads the CNDI module, so this target needs the SDK headers as well.
    swiftSettings: hasNDI ? [.define("WALL_PLAYER_NDI"), .unsafeFlags(["-Xcc", "-I" + ndiDir + "/include"])] : []
))

let package = Package(
    name: "WallPlayer",
    platforms: [.macOS(.v14)],
    products: products,
    targets: targets
)
