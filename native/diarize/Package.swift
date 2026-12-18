// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "ArtemioDiarize",
    platforms: [.macOS(.v15)],
    dependencies: [
        .package(path: "../../.build/FluidAudio")
    ],
    targets: [
        .executableTarget(name: "ArtemioDiarize", dependencies: ["FluidAudio"], path: "Sources")
    ]
)
