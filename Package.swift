// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "FirebaseStructuredLogger",
    platforms: [.iOS(.v17)],
    products: [
        .library(name: "FirebaseStructuredLogger", targets: ["FirebaseStructuredLogger"]),
    ],
    targets: [
        .target(name: "FirebaseStructuredLogger", path: "swift/Sources/FirebaseStructuredLogger"),
    ],
    swiftLanguageModes: [.v6]
)
