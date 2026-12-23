#if os(macOS)
import Foundation
import XCTest

private let repository = URL(filePath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
private let tool = repository.appending(path: "swift/upload-symbols")
private let toolSources = repository.appending(path: "swift/UploadSymbols")
private let builtMapCases = repository.appending(path: "go/testdata/buildmaps/converter")
private let bytesOfCodeInAPiece = 262_144

private struct Ran {
    var status: Int32
    var output: String
    var lines: [String] { output.split(separator: "\n").map(String.init) }
}

@discardableResult
private func execute(_ executable: String, _ arguments: [String], in folder: URL? = nil, environment: [String: String]? = nil) throws -> Ran {
    let process = Process()
    let collected = FileManager.default.temporaryDirectory.appending(path: "fsl-test-\(UUID().uuidString)")
    FileManager.default.createFile(atPath: collected.path, contents: nil)
    defer { try? FileManager.default.removeItem(at: collected) }
    process.executableURL = URL(filePath: executable)
    process.arguments = arguments
    process.currentDirectoryURL = folder
    if let environment { process.environment = environment }
    let output = try FileHandle(forWritingTo: collected)
    process.standardInput = FileHandle.nullDevice
    process.standardOutput = output
    process.standardError = output
    try process.run()
    process.waitUntilExit()
    return Ran(status: process.terminationStatus, output: String(decoding: try Data(contentsOf: collected), as: UTF8.self))
}

private func succeed(_ arguments: [String], in folder: URL? = nil) throws -> String {
    let ran = try execute("/usr/bin/xcrun", arguments, in: folder)
    XCTAssertEqual(ran.status, 0, "\(arguments.joined(separator: " ")): \(ran.output)")
    return ran.output
}

private func write(_ text: String, to file: URL) throws {
    try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    try text.write(to: file, atomically: false, encoding: .utf8)
}

private func program(_ text: String, at file: URL) throws {
    try write(text, to: file)
    try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: file.path)
}

private struct Frame: Equatable, CustomStringConvertible {
    var name: String
    var file: String
    var line: Int
    var description: String { "\(name) (\(file):\(line))" }
}

private struct BuiltMap {
    private var sources: [String] = []
    private var names: [String] = []
    private var lines: [[(column: Int, source: Int, line: Int, name: Int)]] = []

    init(_ file: URL) throws {
        let map = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
        XCTAssertEqual(map["x_fsl"] as? Int, 1)
        sources = try XCTUnwrap(map["sources"] as? [String])
        names = try XCTUnwrap(map["names"] as? [String])
        let digits = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
        let values = Dictionary(uniqueKeysWithValues: digits.enumerated().map { ($1, $0) })
        var source = 0, line = 0, name = 0
        for text in try XCTUnwrap(map["mappings"] as? String).split(separator: ";", omittingEmptySubsequences: false) {
            var column = 0
            lines.append(text.split(separator: ",").map { written in
                var fields: [Int] = []
                var number = 0, shift = 0
                for character in written {
                    let digit = values[character]!
                    number |= (digit & 31) << shift
                    shift += 5
                    if digit < 32 {
                        fields.append(number & 1 == 1 ? -(number >> 1) : number >> 1)
                        (number, shift) = (0, 0)
                    }
                }
                column += fields[0]
                source += fields[1]
                line += fields[2]
                name += fields[4]
                return (column, source, line + 1, name)
            })
        }
    }

    func frames(at offset: Int) -> [Frame] {
        var found: [Frame] = []
        for segments in lines {
            guard let segment = segments.last(where: { $0.column <= offset }) else { break }
            let generated = sources[segment.source] == "<compiler-generated>"
            if generated && names[segment.name].isEmpty { break }
            found.append(Frame(name: names[segment.name], file: sources[segment.source], line: generated ? 0 : segment.line))
        }
        return found
    }
}

private struct UploadedBuild {
    var folder: URL

    func frames(at offset: Int) throws -> [Frame] {
        try BuiltMap(folder.appending(path: "\(offset / bytesOfCodeInAPiece).map")).frames(at: offset)
    }

    func sources() throws -> Set<String> {
        var all = Set<String>()
        for file in try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil) {
            let map = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any]
            all.formUnion(map?["sources"] as? [String] ?? [])
        }
        return all
    }
}

private func atos(_ dwarf: URL, scratch: URL) throws -> (offsets: [Int], frames: [[Frame]]) {
    let header = try succeed(["otool", "-l", dwarf.path])
    func number(_ pattern: Regex<(Substring, Substring)>) throws -> Int {
        try XCTUnwrap(header.firstMatch(of: pattern).flatMap { Int($0.1, radix: 16) })
    }
    let loadAddress = try number(#/segname __TEXT\s+vmaddr 0x([0-9a-f]+)/#)
    let start = try number(#/sectname __text\s+segname __TEXT\s+addr 0x([0-9a-f]+)/#) - loadAddress
    let size = try number(#/sectname __text\s+segname __TEXT\s+addr 0x[0-9a-f]+\s+size 0x([0-9a-f]+)/#)
    let offsets = Array(stride(from: start, to: start + size, by: 4))
    let list = scratch.appending(path: "offsets")
    try write(offsets.map { "0x" + String($0, radix: 16) }.joined(separator: "\n"), to: list)
    let output = try succeed(["atos", "-o", dwarf.path, "-offset", "-i", "-fullPath", "-f", list.path])
    var frames: [[Frame]] = [[]]
    for text in output.split(separator: "\n", omittingEmptySubsequences: false) {
        if text.isEmpty {
            frames.append([])
        } else if let match = text.wholeMatch(of: #/^(.*?) \(in .*?\) (?:\((.*):([0-9]+)\)|\+ [0-9]+)$/#) {
            let line = match.3.flatMap { Int($0) } ?? 0
            let path = match.2.map(String.init) ?? "<compiler-generated>"
            let generated = line == 0 || path.hasSuffix("<compiler-generated>")
            frames[frames.count - 1].append(Frame(name: String(match.1), file: generated ? "<compiler-generated>" : (path as NSString).lastPathComponent, line: generated ? 0 : line))
        }
    }
    XCTAssertGreaterThanOrEqual(frames.count, offsets.count)
    return (offsets, Array(frames.prefix(offsets.count)))
}

private func differences(_ build: UploadedBuild, _ expected: (offsets: [Int], frames: [[Frame]]), shiftedBy shift: Int = 0) throws -> [String] {
    var maps: [Int: BuiltMap] = [:]
    var found: [String] = []
    for (offset, frames) in zip(expected.offsets, expected.frames) where !frames.isEmpty {
        let number = (offset + shift) / bytesOfCodeInAPiece
        if maps[number] == nil { maps[number] = try BuiltMap(build.folder.appending(path: "\(number).map")) }
        let read = maps[number]!.frames(at: offset + shift).map {
            Frame(name: $0.name, file: ($0.file as NSString).lastPathComponent, line: $0.line)
        }
        if read != frames { found.append("0x\(String(offset, radix: 16)): map \(read), atos \(frames)") }
    }
    return found
}

private let appSource = """
import Foundation

struct Checkout {
    var total = 10
    @inline(__always) func discount(_ x: Int) -> Int { x &* 2 &+ Int.random(in: 0...1) }
    func applyDiscount(_ values: [Int]) -> Int { values.map { discount($0) }.reduce(0, +) }
    @inline(never) func generic<A: CustomStringConvertible>(_ a: A) -> String {
        defer { print("done") }
        return a.description + total.description
    }
    func load() async -> Int {
        try? await Task.sleep(nanoseconds: 1)
        return await Task { () -> Int in outside(total) }.value
    }
}

final class Screen {
    var log: [String] = []
    func tapped() { [1, 2].forEach { log.append(Checkout().generic($0)) } }
}

let checkout = Checkout()
print(checkout.applyDiscount([1, 2, 3]), checkout.generic(1), vendor(4))
Screen().tapped()
print(await checkout.load())
"""

private let packageSource = """
@inline(__always) func outside(_ x: Int) -> Int {
    precondition(x > 0, "not positive")
    return x + vendor(x)
}
"""

private let vendorSource = """
@inline(__always) func vendor(_ x: Int) -> Int { x &* 3 }
"""

private let deeplyNestedViews: String = {
    let modifiers = [
        "padding()", "background(Color.red)", "overlay(Text(name))", "frame(width: 10)", "offset(x: 1)",
        "opacity(0.5)", "clipShape(Circle())", "layoutPriority(1)", "accessibilityLabel(name)",
    ]
    func modified(_ view: String, _ count: Int, from first: Int) -> String {
        view + (0..<count).map { "." + modifiers[(first + $0 * 2) % modifiers.count] }.joined()
    }
    let parts = ["HStack", "VStack", "ZStack", "Group", "LazyVStack", "ScrollView"].enumerated().map { number, container in
        """
          @ViewBuilder var part\(number): some View {
            \(container) {
              \(modified("Text(name)", 4, from: number))
              if count > \(number) { \(modified("Image(systemName: name)", 4, from: number + 2)) } else { \(modified("Color.red", 5, from: number + 4)) }
              \(modified("Color.blue", 5, from: number + 5))
            }.\(modifiers[number])
          }
        """
    }
    return """
    import SwiftUI

    struct Screen: View {
      @State var count = 0
      var name = "a"
    \(parts.joined(separator: "\n"))
      var body: some View {
        List { Section { part0; part1; part2 } header: { part3 } footer: { part4 }; part5 }
      }
    }

    MainActor.assumeIsolated { print(ImageRenderer(content: Screen()).cgImage as Any) }
    """
}()

private final class Fixture: @unchecked Sendable {
    let folder: URL
    let project: URL
    let dsym: URL
    let dwarfName = "App"
    let binary: URL
    let frameworkWithoutLines: URL
    let compiledTool: URL

    init() throws {
        let made = FileManager.default.temporaryDirectory.appending(path: "fsl-upload-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: made, withIntermediateDirectories: true)
        let real = try XCTUnwrap(realpath(made.path, nil))
        defer { free(real) }
        folder = URL(filePath: String(cString: real), directoryHint: .isDirectory)
        let repository = folder.appending(path: "repo")
        project = repository.appending(path: "ios")
        try FileManager.default.createDirectory(at: repository.appending(path: ".git"), withIntermediateDirectories: true)
        let sources = [
            (project.appending(path: "App/main.swift"), appSource),
            (repository.appending(path: "Packages/Core/Outside.swift"), packageSource),
            (folder.appending(path: "elsewhere/Vendor.swift"), vendorSource),
        ]
        for (file, text) in sources { try write(text, to: file) }
        let object = folder.appending(path: "App.o")
        binary = folder.appending(path: "App")
        dsym = folder.appending(path: "App.app.dSYM")
        _ = try succeed(["swiftc", "-g", "-O", "-wmo", "-module-name", "App", "-emit-object", "-o", object.path] + sources.map(\.0.path), in: project)
        _ = try succeed(["swiftc", "-o", binary.path, object.path])
        _ = try succeed(["dsymutil", binary.path, "-o", dsym.path])

        let library = folder.appending(path: "Bare.c")
        try write("int bare(int x) { return x + 1; }\n", to: library)
        let bare = folder.appending(path: "Bare")
        _ = try succeed(["clang", "-dynamiclib", library.path, "-o", bare.path])
        frameworkWithoutLines = folder.appending(path: "Bare.framework.dSYM")
        _ = try succeed(["dsymutil", bare.path, "-o", frameworkWithoutLines.path])

        compiledTool = folder.appending(path: "tool/upload-symbols")
        try FileManager.default.createDirectory(at: compiledTool.deletingLastPathComponent(), withIntermediateDirectories: true)
        let files = try FileManager.default.contentsOfDirectory(atPath: toolSources.path).map { toolSources.appending(path: $0).path }
        _ = try succeed(["swiftc", "-module-name", "UploadSymbols", "-o", compiledTool.path] + files)
    }

    var dwarf: URL { dsym.appending(path: "Contents/Resources/DWARF/\(dwarfName)") }

    static let shared = Result { try Fixture() }
}

private struct Run {
    let folder: URL
    let gcloud: URL
    let fixture: Fixture

    init(_ fixture: Fixture) throws {
        self.fixture = fixture
        folder = fixture.folder.appending(path: "run-\(UUID().uuidString)")
        gcloud = folder.appending(path: "bin/gcloud")
        try program("""
        #!/bin/sh
        printf '%s\\n' "$@" > '\(folder.path)/arguments'
        printf '%s' "${CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE-}" > '\(folder.path)/key-used'
        for argument; do case "$argument" in */scratch/maps/*) rm -rf '\(folder.path)/uploaded'; mkdir '\(folder.path)/uploaded'; cp -R "$argument" '\(folder.path)/uploaded/' ;; esac; done
        """, at: gcloud)
    }

    var environment: [String: String] {
        [
            "HOME": folder.path, "PATH": "/usr/bin:/bin", "TMPDIR": folder.path,
            "CLOUDSDK_CONFIG": folder.appending(path: "no-sign-in").path, "FSL_GCLOUD": gcloud.path,
        ]
    }

    func archive(dsyms: [URL]? = nil, plistBucket: String? = nil) throws -> URL {
        let archive = folder.appending(path: "Made.xcarchive")
        let files = FileManager.default
        try? files.removeItem(at: archive)
        try files.createDirectory(at: archive.appending(path: "dSYMs"), withIntermediateDirectories: true)
        for dsym in dsyms ?? [fixture.dsym] {
            try files.copyItem(at: dsym, to: archive.appending(path: "dSYMs/\(dsym.lastPathComponent)"))
        }
        try write("""
        <?xml version="1.0"?><plist version="1.0"><dict><key>ApplicationProperties</key><dict>
        <key>ApplicationPath</key><string>Applications/App.app</string></dict></dict></plist>
        """, to: archive.appending(path: "Info.plist"))
        if let plistBucket {
            try write("""
            <?xml version="1.0"?><plist version="1.0"><dict><key>STORAGE_BUCKET</key><string>\(plistBucket)</string></dict></plist>
            """, to: archive.appending(path: "Products/Applications/App.app/GoogleService-Info.plist"))
        }
        return archive
    }

    func upload(_ arguments: [String], _ more: [String: String] = [:]) throws -> Ran {
        try execute(fixture.compiledTool.path, arguments, in: folder, environment: environment.merging(more) { _, new in new })
    }

    func text(_ name: String) -> String? {
        try? String(contentsOf: folder.appending(path: name), encoding: .utf8)
    }

    func build(under prefix: String = "sourcemaps") throws -> UploadedBuild {
        let top = folder.appending(path: "uploaded/\(prefix)")
        let names = try FileManager.default.contentsOfDirectory(atPath: top.path)
        XCTAssertEqual(names.count, 1)
        return UploadedBuild(folder: top.appending(path: try XCTUnwrap(names.first)))
    }
}

private let bucket = ["FIREBASE_STORAGE_BUCKET": "made-up-bucket"]

final class UploadSymbolsTests: XCTestCase {
    private func fixture() throws -> Fixture { try Fixture.shared.get() }

    func testEveryFrameIsThatOfAtos() throws {
        let made = try Run(fixture())
        let ran = try made.upload([made.archive().path], bucket)
        XCTAssertEqual(ran.status, 0, ran.output)
        let build = try made.build()
        let expected = try atos(made.fixture.dwarf, scratch: made.folder)

        XCTAssertEqual(try differences(build, expected), [])

        let frames = expected.frames.flatMap { $0 }
        XCTAssertGreaterThan(frames.count, 500)
        XCTAssertGreaterThan(expected.frames.filter { $0.count > 2 }.count, 10, "inlined more than once")
        for part in ["closure #1 in Checkout.applyDiscount", "Checkout.load()", "partial apply for", "specialized", "generic<A>", "$defer"] {
            XCTAssertTrue(frames.contains { $0.name.contains(part) }, "no frame with \(part)")
        }
        XCTAssertTrue(frames.contains { $0.file == "Vendor.swift" && $0.line > 0 })
        XCTAssertGreaterThan(try differences(build, expected, shiftedBy: 4).count, 50, "the comparison sees a map that is off")
    }

    func testPathsStartAtTheRepositoryAndNoneNamesAHomeFolder() throws {
        let made = try Run(fixture())
        XCTAssertEqual(try made.upload([made.archive().path], bucket).status, 0)
        let build = try made.build()
        let sources = try build.sources()
        XCTAssertTrue(sources.isSuperset(of: ["ios/App/main.swift", "Packages/Core/Outside.swift", "Vendor.swift"]), "\(sources)")
        for file in try FileManager.default.contentsOfDirectory(at: build.folder, includingPropertiesForKeys: nil) {
            let text = try String(contentsOf: file, encoding: .utf8)
            XCTAssertFalse(text.contains(made.fixture.folder.path) || text.contains("/Users/") || text.contains(NSHomeDirectory()))
        }
    }

    func testAnArchiveNamesAProjectFolderWhenToldAndSaysWhenNothingIsInIt() throws {
        let made = try Run(fixture())
        let told = try made.upload([made.archive().path, "--project-folder=\(made.fixture.project.path)", "--prefix", "/maps/ios/"], bucket)
        XCTAssertEqual(told.status, 0, told.output)
        let sources = try made.build(under: "maps/ios").sources()
        XCTAssertTrue(sources.isSuperset(of: ["App/main.swift", "Outside.swift"]), "\(sources)")
        XCTAssertEqual(try made.upload([made.archive().path, "--project-folder=\(made.fixture.project.path)/App"], bucket).status, 0)
        XCTAssertTrue(try made.build().sources().contains("./main.swift"))

        let elsewhere = try made.upload([made.archive().path, "--project-folder", made.folder.path], bucket)
        XCTAssertEqual(elsewhere.status, 0, elsewhere.output)
        XCTAssertTrue(elsewhere.output.contains("warning: upload-symbols: no source file of the app is inside its project folder"), elsewhere.output)
    }

    func testTheBucketComesFromTheSettingElseFromTheAppsPlist() throws {
        let made = try Run(fixture())
        let fromPlist = try made.upload([made.archive(plistBucket: "from-the-plist").path])
        XCTAssertEqual(fromPlist.status, 0, fromPlist.output)
        XCTAssertEqual(made.text("arguments")?.split(separator: "\n").last, "gs://from-the-plist/")

        XCTAssertEqual(try made.upload([made.archive(plistBucket: "from-the-plist").path], bucket).status, 0)
        XCTAssertEqual(made.text("arguments")?.split(separator: "\n").last, "gs://made-up-bucket/")

        let neither = try made.upload([made.archive().path])
        XCTAssertEqual(neither.status, 1)
        XCTAssertTrue(neither.output.hasPrefix("error: upload-symbols: no bucket to upload to. Set FIREBASE_STORAGE_BUCKET"), neither.output)
    }

    func testGcloudGetsOnePlainUploadAndTheLastLineSaysWhatWasDone() throws {
        let made = try Run(fixture())
        let archive = try made.archive()
        let ran = try made.upload([archive.path], bucket)
        XCTAssertEqual(ran.lines.last?.wholeMatch(of: #/note: upload-symbols: uploaded the maps of 1 build: 1 piece, [0-9.]+ MB, to gs://made-up-bucket/sourcemaps//#) != nil, true, ran.output)
        let arguments = try XCTUnwrap(made.text("arguments")).split(separator: "\n").map(String.init)
        XCTAssertEqual(Array(arguments.prefix(6)), ["--quiet", "storage", "cp", "--recursive", "--gzip-in-flight-all", "--content-type=application/json"])
        XCTAssertEqual(made.text("key-used"), "")

        let first = try Data(contentsOf: made.build().folder.appending(path: "0.map"))
        XCTAssertEqual(try made.upload([archive.path], bucket).status, 0)
        XCTAssertEqual(try Data(contentsOf: made.build().folder.appending(path: "0.map")), first)
    }

    func testAKeyFileIsUsedOrTheRunStops() throws {
        let made = try Run(fixture())
        let archive = try made.archive().path
        try write("{}", to: made.folder.appending(path: "keys/upload.json"))
        let used = try made.upload([archive], bucket.merging(["GOOGLE_APPLICATION_CREDENTIALS": "~/keys/upload.json"]) { $1 })
        XCTAssertEqual(used.status, 0, used.output)
        XCTAssertEqual(made.text("key-used"), made.folder.path + "/keys/upload.json")

        try FileManager.default.removeItem(at: made.folder.appending(path: "arguments"))
        let missing = try made.upload([archive], bucket.merging(["GOOGLE_APPLICATION_CREDENTIALS": "~/keys/none.json"]) { $1 })
        XCTAssertEqual(missing.status, 1)
        XCTAssertTrue(missing.output.contains("GOOGLE_APPLICATION_CREDENTIALS names ~/keys/none.json, which is not a file"), missing.output)
        XCTAssertNil(made.text("arguments"))
    }

    func testARefusedUploadStopsWithWhatToDo() throws {
        let made = try Run(fixture())
        try program("#!/bin/sh\necho \"ERROR: (gcloud.storage.cp) HTTPError 403: $HOME/x does not have storage.objects.create access\" >&2\nexit 1\n", at: made.gcloud)
        let ran = try made.upload([made.archive().path], bucket)
        XCTAssertEqual(ran.status, 1)
        XCTAssertEqual(ran.lines.filter { $0.hasPrefix("error: ") }.count, 1)
        XCTAssertTrue(ran.output.contains("roles/storage.objectUser"), ran.output)
        XCTAssertFalse(ran.output.contains(made.folder.path), ran.output)
    }

    func testGcloudIsFoundThroughTheLoginShell() throws {
        let made = try Run(fixture())
        let addsItsFolder = "export PATH='\(made.gcloud.deletingLastPathComponent().path)':\"$PATH\"\n"
        for profile in [".zprofile", ".bash_profile", ".profile"] { try write(addsItsFolder, to: made.folder.appending(path: profile)) }
        var environment = made.environment.merging(bucket) { $1 }
        environment["FSL_GCLOUD"] = nil
        let ran = try execute(made.fixture.compiledTool.path, [made.archive().path], in: made.folder, environment: environment)
        XCTAssertEqual(ran.status, 0, ran.output)
        XCTAssertNotNil(made.text("arguments"))
    }

    func testTheBuildStepReadsItsInputFilesAndNamesTheDsymsItWasNotGiven() throws {
        let made = try Run(fixture())
        let products = made.folder.appending(path: "Products")
        try FileManager.default.createDirectory(at: products.appending(path: "Widget.appex.dSYM"), withIntermediateDirectories: true)
        try FileManager.default.copyItem(at: made.fixture.dsym, to: products.appending(path: "App.app.dSYM"))
        var step = bucket.merging([
            "ACTION": "install", "SRCROOT": made.fixture.project.path, "DWARF_DSYM_FOLDER_PATH": products.path,
            "SCRIPT_INPUT_FILE_COUNT": "1", "SCRIPT_INPUT_FILE_0": products.appending(path: "App.app.dSYM/Contents/Resources/DWARF/App").path,
        ]) { $1 }
        let ran = try made.upload([], step)
        XCTAssertEqual(ran.status, 0, ran.output)
        XCTAssertTrue(ran.output.contains("warning: upload-symbols: Widget.appex.dSYM was not uploaded"), ran.output)
        XCTAssertTrue(ran.output.contains("$(DWARF_DSYM_FOLDER_PATH)/Widget.appex.dSYM/Contents/Resources/DWARF/Widget"), ran.output)
        XCTAssertTrue(try made.build().sources().contains("ios/App/main.swift"))

        step["SCRIPT_INPUT_FILE_0"] = products.appending(path: "Gone.app.dSYM/Contents/Resources/DWARF/Gone").path
        XCTAssertTrue(try made.upload([], step).output.hasPrefix("error: upload-symbols: there is no Gone.app.dSYM"))
        step["SCRIPT_INPUT_FILE_COUNT"] = "0"
        XCTAssertTrue(try made.upload([], step).output.contains("has no dSYM among its Input Files"))
    }

    func testADsymWithoutLineNumbersIsAnErrorForTheAppAndLeftOutOtherwise() throws {
        let made = try Run(fixture())
        let ran = try made.upload([made.archive(dsyms: [made.fixture.dsym, made.fixture.frameworkWithoutLines]).path], bucket)
        XCTAssertEqual(ran.status, 0, ran.output)
        XCTAssertTrue(ran.output.contains("warning: upload-symbols: Bare.framework.dSYM has no line numbers"), ran.output)

        let appWithout = made.folder.appending(path: "bare/App.app.dSYM")
        try FileManager.default.createDirectory(at: appWithout.deletingLastPathComponent(), withIntermediateDirectories: true)
        try FileManager.default.copyItem(at: made.fixture.frameworkWithoutLines, to: appWithout)
        try FileManager.default.removeItem(at: made.folder.appending(path: "arguments"))
        let stopped = try made.upload([made.archive(dsyms: [appWithout]).path], bucket)
        XCTAssertEqual(stopped.status, 1)
        XCTAssertTrue(stopped.output.contains("error: upload-symbols: App.app.dSYM gives no line numbers"), stopped.output)
        XCTAssertNil(made.text("arguments"))
    }

    func testTheScriptDoesNothingInABuildThatIsNoArchiveAndSaysOffInOneLine() throws {
        let off = "note: upload-symbols: FSL_UPLOAD_MAPS=off, so no symbol maps were uploaded.\n"
        let build = try execute(tool.path, [], environment: ["ACTION": "build"])
        XCTAssertEqual([build.status, Int32(build.output.count)], [0, 0])
        XCTAssertEqual(try execute(tool.path, [], environment: ["ACTION": "install", "FSL_UPLOAD_MAPS": "off"]).output, off)
        XCTAssertEqual(try execute(tool.path, ["Made.xcarchive"], environment: ["FSL_UPLOAD_MAPS": "off"]).output, off)
        XCTAssertEqual(try execute(tool.path, [], environment: [:]).status, 2)
    }

    func testTheScriptCompilesAndUploads() throws {
        let made = try Run(fixture())
        let environment = made.environment.merging(bucket) { $1 }
            .merging(["SDKROOT": "/no/such/iPhoneOS.sdk", "IPHONEOS_DEPLOYMENT_TARGET": "17.0"]) { $1 }
        let ran = try execute(tool.path, [made.archive().path], in: made.folder, environment: environment)
        XCTAssertEqual(ran.status, 0, ran.output)
        XCTAssertEqual(try made.build().folder.lastPathComponent.count, 36)
    }

    func testAMapThatDiffersFromAtosStopsTheRun() throws {
        let made = try Run(fixture())
        let driver = made.folder.appending(path: "driver/main.swift")
        try write("""
        import Foundation
        let dsym = URL(fileURLWithPath: CommandLine.arguments[1])
        let scratch = URL(fileURLWithPath: CommandLine.arguments[2])
        let build = try builds(inDwarfFile: dsym)[0]
        let found = try changes(in: build, try readDwarf(dsym, build), root: nil, scratch: scratch)
        let wrong = found.map { Change(offset: $0.offset, levels: $0.levels.map { Level(name: $0.name, source: $0.source, line: $0.line + 1) }) }
        for (label, maps) in [("right", found), ("wrong", wrong)] {
            do {
                try checkAgainstAtos(try mapPieces(maps), maps, dsym, build, root: nil, scratch: scratch)
                print("\\(label): passed")
            } catch let stop as Stop {
                print("\\(label): \\(stop.message)")
            }
        }
        """, to: driver)
        let sources = try FileManager.default.contentsOfDirectory(atPath: toolSources.path)
            .filter { $0 != "main.swift" }.map { toolSources.appending(path: $0).path }
        let program = made.folder.appending(path: "driver/check")
        _ = try succeed(["swiftc", "-module-name", "Check", "-o", program.path, driver.path] + sources)
        let ran = try execute(program.path, [made.fixture.dwarf.path, made.folder.path])
        XCTAssertEqual(ran.lines.first, "right: passed", ran.output)
        XCTAssertTrue(ran.output.contains("wrong: The map of App differs from atos at offset"), ran.output)
    }

    func testTheReceiversCasesAreWhatTheConverterWrites() throws {
        let made = try Run(fixture())
        let driver = made.folder.appending(path: "cases/main.swift")
        try write("""
        import Foundation
        let places = try String(contentsOfFile: CommandLine.arguments[1], encoding: .utf8)
        let changes = try places.split(separator: "\\n").map { try JSONDecoder().decode(Change.self, from: Data($0.utf8)) }
        for (number, map) in try mapPieces(changes).enumerated() {
            try map.write(to: URL(fileURLWithPath: CommandLine.arguments[2] + "/\\(number).map"))
        }
        """, to: driver)
        let program = made.folder.appending(path: "cases/write")
        _ = try succeed(["swiftc", "-module-name", "Cases", "-o", program.path, driver.path, toolSources.appending(path: "MapPieces.swift").path])
        let written = made.folder.appending(path: "cases/written")
        try FileManager.default.createDirectory(at: written, withIntermediateDirectories: true)
        XCTAssertEqual(try execute(program.path, [builtMapCases.appending(path: "places.jsonl").path, written.path]).status, 0)
        let names = try FileManager.default.contentsOfDirectory(atPath: written.path).sorted()
        XCTAssertEqual(names, try FileManager.default.contentsOfDirectory(atPath: builtMapCases.path).filter { $0.hasSuffix(".map") }.sorted())
        for name in names {
            XCTAssertEqual(
                try String(contentsOf: written.appending(path: name), encoding: .utf8),
                try String(contentsOf: builtMapCases.appending(path: name), encoding: .utf8), name)
        }
    }

    func testNamesOfDeeplyNestedViewsAreShortened() throws {
        let made = try Run(fixture())
        let source = made.folder.appending(path: "views/main.swift")
        try write(deeplyNestedViews, to: source)
        let object = made.folder.appending(path: "views/App.o")
        let binary = made.folder.appending(path: "views/Views")
        let dsym = made.folder.appending(path: "views/App.app.dSYM")
        _ = try succeed(["swiftc", "-g", "-O", "-wmo", "-module-name", "App", "-emit-object", "-o", object.path, source.path])
        _ = try succeed(["swiftc", "-o", binary.path, object.path])
        _ = try succeed(["dsymutil", binary.path, "-o", dsym.path])
        let stored = try succeed(["nm", "-j", dsym.appending(path: "Contents/Resources/DWARF/Views").path])
        let shown = try execute("/bin/sh", ["-c", "xcrun nm -j '\(dsym.path)/Contents/Resources/DWARF/Views' | sed 's/^_//' | xcrun swift-demangle -simplified -compact"])
        XCTAssertFalse(stored.isEmpty)
        XCTAssertGreaterThan(shown.lines.map(\.count).max() ?? 0, 2_000, "the made-up app no longer has a long name")

        let ran = try made.upload([made.archive(dsyms: [dsym]).path], bucket)
        XCTAssertEqual(ran.status, 0, ran.output)
        var names: [String] = []
        for file in try FileManager.default.contentsOfDirectory(at: made.build().folder, includingPropertiesForKeys: nil) {
            let data = try Data(contentsOf: file)
            XCTAssertLessThan(data.count, 150_000, file.lastPathComponent)
            names += try XCTUnwrap((JSONSerialization.jsonObject(with: data) as? [String: Any])?["names"] as? [String])
        }
        XCTAssertLessThanOrEqual(names.map(\.count).max() ?? 0, 300)
        XCTAssertTrue(names.contains { $0.contains("<…>") })
    }

    func testALongNameLosesItsGenericArgumentsAndIsCutOnlyWhereThatIsNotEnough() throws {
        let made = try Run(fixture())
        let type = String(repeating: "Pair<Int, ", count: 40) + "Int" + String(repeating: ">", count: 40)
        let plain = String(repeating: "a", count: 400)
        let written = [
            "Card<\(type)>.total(_:)": "Card<…>.total(_:)",
            "closure #1 (\(type)) -> () in Card<\(type)>.body.getter": "closure #1 (Pair<…>) -> () in Card<…>.body.getter",
            "static Card<\(type)>.< infix(_:_:)": "static Card<…>.< infix(_:_:)",
            "static Card<\(type)>.<< infix(_:_:)": String("static Card<\(type)>.<< infix(_:_:)".prefix(299)) + "…",
            plain: String(plain.prefix(299)) + "…",
            String(plain.prefix(300)): String(plain.prefix(300)),
        ]
        let driver = made.folder.appending(path: "names/main.swift")
        try write("""
        import Foundation
        let names = try JSONDecoder().decode([String].self, from: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
        try JSONEncoder().encode(names.map(shortened)).write(to: URL(fileURLWithPath: CommandLine.arguments[2]))
        """, to: driver)
        let program = made.folder.appending(path: "names/shorten")
        _ = try succeed(["swiftc", "-module-name", "Names", "-o", program.path, driver.path, toolSources.appending(path: "MapPieces.swift").path])
        let input = made.folder.appending(path: "names/input.json")
        let output = made.folder.appending(path: "names/output.json")
        let names = written.keys.sorted()
        try JSONEncoder().encode(names).write(to: input)
        XCTAssertEqual(try execute(program.path, [input.path, output.path]).status, 0)
        XCTAssertEqual(try JSONDecoder().decode([String].self, from: Data(contentsOf: output)), names.map { written[$0]! })
    }

    override class func tearDown() {
        if case .success(let fixture) = Fixture.shared { try? FileManager.default.removeItem(at: fixture.folder) }
        super.tearDown()
    }
}
#endif
