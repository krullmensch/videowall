// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "VideowandControl",
    platforms: [.macOS(.v14)],
    products: [
        .library(name: "WallControlCore", targets: ["WallControlCore"]),
        .executable(name: "VideowandApp", targets: ["VideowandApp"]),
    ],
    targets: [
        .target(name: "WallControlCore"),
        .executableTarget(name: "VideowandApp", dependencies: ["WallControlCore"]),
        .testTarget(name: "WallControlCoreTests", dependencies: ["WallControlCore"]),
    ]
)
