// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "FirebaseStructuredLogger",
    platforms: [.iOS(.v18), .macOS(.v14)],
    products: [
        .library(name: "FirebaseStructuredLogger", targets: ["FirebaseStructuredLogger"]),
        .library(name: "FirebaseStructuredLoggerTesting", targets: ["FirebaseStructuredLoggerTesting"]),
    ],
    targets: [
        .target(
            name: "FirebaseStructuredLogger",
            path: "swift/Sources/FirebaseStructuredLogger",
            resources: [.copy("PrivacyInfo.xcprivacy")]
        ),
        .target(
            name: "FirebaseStructuredLoggerTesting",
            dependencies: ["FirebaseStructuredLogger"],
            path: "swift/Sources/FirebaseStructuredLoggerTesting"
        ),
        .testTarget(
            name: "FirebaseStructuredLoggerTests",
            dependencies: ["FirebaseStructuredLogger", "FirebaseStructuredLoggerTesting"],
            path: "swift/Tests/FirebaseStructuredLoggerTests"
        ),
    ],
    swiftLanguageModes: [.v6]
)
