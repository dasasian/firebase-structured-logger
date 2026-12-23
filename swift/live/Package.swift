// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "FSLLive",
    platforms: [.macOS(.v14)],
    dependencies: [.package(name: "FirebaseStructuredLogger", path: "../..")],
    targets: [
        .executableTarget(
            name: "FSLLive",
            dependencies: [.product(name: "FirebaseStructuredLogger", package: "FirebaseStructuredLogger")]
        ),
    ],
    swiftLanguageModes: [.v6]
)
