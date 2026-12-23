import Foundation

private let defaultPrefix = "sourcemaps"
private let dwarfFolder = ".dSYM/Contents/Resources/DWARF/"
private let googlePlist = "GoogleService-Info.plist"

private struct Arguments {
    var archive: URL?
    var prefix = defaultPrefix
    var projectFolder: String?

    init(_ given: [String]) throws {
        var rest = given[...]
        let example = "Example: upload-symbols MyApp.xcarchive --prefix=sourcemaps"
        while let argument = rest.popFirst() {
            if argument.hasPrefix("--") {
                let parts = argument.split(separator: "=", maxSplits: 1).map(String.init)
                let flag = argument.hasSuffix("=") ? argument : parts[0]
                guard flag == "--prefix" || flag == "--project-folder" else {
                    throw Stop("unknown option \(flag). The options are --prefix and --project-folder. \(example)")
                }
                guard let value = parts.count == 2 ? parts[1] : rest.popFirst(), !value.hasPrefix("--") else {
                    throw Stop("\(flag) needs a value. \(example)")
                }
                if flag == "--prefix" {
                    prefix = value.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
                    if prefix.isEmpty { prefix = defaultPrefix }
                } else {
                    projectFolder = URL(fileURLWithPath: value).path
                }
            } else {
                guard argument.hasSuffix(".xcarchive") || argument.hasSuffix(".xcarchive/"), archive == nil else {
                    throw Stop("\(withoutHomeFolders(argument)) is not one .xcarchive. \(example)")
                }
                archive = URL(fileURLWithPath: argument)
            }
        }
    }
}

private struct DsymFile {
    var dwarf: URL
    var dsymName: String
    var isRequired: Bool
}

private func dsymName(of dwarf: URL) -> String {
    dwarf.pathComponents.last { $0.hasSuffix(".dSYM") } ?? dwarf.lastPathComponent
}

private func inputFiles(_ environment: [String: String]) -> [String] {
    (0..<(Int(environment["SCRIPT_INPUT_FILE_COUNT"] ?? "") ?? 0)).compactMap { environment["SCRIPT_INPUT_FILE_\($0)"] }
}

private let inputFileToAdd =
    "$(DWARF_DSYM_FOLDER_PATH)/$(DWARF_DSYM_FILE_NAME)/Contents/Resources/DWARF/$(PRODUCT_NAME)"

private func dsymsOfTheStep(_ environment: [String: String]) throws -> [DsymFile] {
    let declared = inputFiles(environment)
    let dwarfs = declared.filter { $0.contains(dwarfFolder) }.map { URL(fileURLWithPath: $0) }
    guard !dwarfs.isEmpty else {
        throw Stop("this build step has no dSYM among its Input Files, and Xcode's sandbox hides any other file. Add this line to Input Files: \(inputFileToAdd)")
    }
    return try dwarfs.map { dwarf in
        guard FileManager.default.fileExists(atPath: dwarf.path) else {
            throw Stop("there is no \(dsymName(of: dwarf)), so no symbol maps were uploaded. Set the build setting Debug Information Format (DEBUG_INFORMATION_FORMAT) to DWARF with dSYM File, and keep this step the last one.")
        }
        return DsymFile(dwarf: dwarf, dsymName: dsymName(of: dwarf), isRequired: true)
    }
}

private func warnAboutDsymsNotDeclared(_ environment: [String: String], _ uploaded: [DsymFile]) {
    guard let folder = environment["DWARF_DSYM_FOLDER_PATH"],
          let names = try? FileManager.default.contentsOfDirectory(atPath: folder) else { return }
    let known = Set(uploaded.map(\.dsymName))
    for name in names.sorted() where name.hasSuffix(".dSYM") && !known.contains(name) {
        let binary = ((name as NSString).deletingPathExtension as NSString).deletingPathExtension
        print("warning: upload-symbols: \(name) was not uploaded, so a crash in it stays unreadable. Add to this step's Input Files: $(DWARF_DSYM_FOLDER_PATH)/\(name)/Contents/Resources/DWARF/\(binary)")
    }
}

private func applicationPath(in archive: URL) -> String? {
    let information = NSDictionary(contentsOf: archive.appendingPathComponent("Info.plist"))
    return (information?["ApplicationProperties"] as? NSDictionary)?["ApplicationPath"] as? String
}

private func dsyms(in archive: URL) throws -> [DsymFile] {
    let folder = archive.appendingPathComponent("dSYMs")
    let application = applicationPath(in: archive).map { ($0 as NSString).lastPathComponent + ".dSYM" }
    var found: [DsymFile] = []
    for name in ((try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []).sorted() {
        let inside = folder.appendingPathComponent(name).appendingPathComponent("Contents/Resources/DWARF")
        for binary in ((try? FileManager.default.contentsOfDirectory(atPath: inside.path)) ?? []).sorted() {
            let isRequired = application.map { $0 == name } ?? name.hasSuffix(".app.dSYM")
            found.append(DsymFile(dwarf: inside.appendingPathComponent(binary), dsymName: name, isRequired: isRequired || name.hasSuffix(".appex.dSYM")))
        }
    }
    guard !found.isEmpty else {
        throw Stop("there is no dSYM in \(archive.lastPathComponent). Set the build setting Debug Information Format to DWARF with dSYM File and archive again.")
    }
    return found
}

private func bucketName(_ environment: [String: String], _ arguments: Arguments) throws -> String {
    var named = environment["FIREBASE_STORAGE_BUCKET"] ?? ""
    if named.isEmpty {
        let plist: String?
        if let archive = arguments.archive {
            plist = applicationPath(in: archive).map {
                archive.appendingPathComponent("Products").appendingPathComponent($0).appendingPathComponent(googlePlist).path
            }
        } else {
            plist = inputFiles(environment).first { ($0 as NSString).lastPathComponent == googlePlist }
        }
        named = plist.flatMap { NSDictionary(contentsOfFile: $0)?["STORAGE_BUCKET"] as? String } ?? ""
    }
    if named.hasPrefix("gs://") { named.removeFirst(5) }
    named = named.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    guard !named.isEmpty else {
        let file = arguments.archive == nil
            ? "add $(TARGET_BUILD_DIR)/$(UNLOCALIZED_RESOURCES_FOLDER_PATH)/\(googlePlist) to this step's Input Files"
            : "archive an app that holds a \(googlePlist) with STORAGE_BUCKET"
        throw Stop("no bucket to upload to. Set FIREBASE_STORAGE_BUCKET to its name, or \(file). Set FSL_UPLOAD_MAPS=off to build without maps.")
    }
    return named
}

private func projectFolderOfTheEntryPoint(_ builds: [(DsymFile, Build, Dwarf)]) -> String? {
    guard var folder = builds.first(where: { $0.0.isRequired && $0.2.folderOfTheEntryPoint != nil })?.2.folderOfTheEntryPoint
    else { return nil }
    if folder.hasSuffix(".xcodeproj") || folder.hasSuffix(".xcworkspace") { folder = (folder as NSString).deletingLastPathComponent }
    return folder
}

private func isInTheProject(_ source: String) -> Bool {
    source.contains("/") && !source.hasPrefix("/") && !source.hasPrefix("../") && source != compilerGeneratedSource
        && !source.contains(#/(^|/)(Pods|Carthage|SourcePackages/checkouts|\.build/checkouts)//#)
}

private func counted(_ number: Int, _ word: String) -> String {
    "\(number) \(word)\(number == 1 ? "" : "s")"
}

private func codeOfEachProcessor(_ dsym: DsymFile) throws -> [Build] {
    try builds(inDwarfFile: dsym.dwarf)
}

private func uploadSymbols() throws {
    let environment = ProcessInfo.processInfo.environment
    let arguments = try Arguments(Array(CommandLine.arguments.dropFirst()))
    let scratch = URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent().appendingPathComponent("scratch")
    let files = FileManager.default
    try files.createDirectory(at: scratch, withIntermediateDirectories: true)

    let dsymFiles = try arguments.archive.map(dsyms(in:)) ?? dsymsOfTheStep(environment)
    let bucket = try bucketName(environment, arguments)
    let key = try keyFile(named: environment)
    let gcloud = try findGcloud(environment, scratch: scratch)

    var builds: [(DsymFile, Build, Dwarf)] = []
    var seen = Set<String>()
    for dsym in dsymFiles {
        let slices: [Build]
        do {
            slices = try codeOfEachProcessor(dsym)
        } catch let stop as Stop {
            throw Stop("\(dsym.dsymName) cannot be read: \(stop.message).")
        }
        var withLines = 0
        for slice in slices where !seen.contains(slice.uuid) {
            let dwarf = try readDwarf(dsym.dwarf, slice)
            guard dwarf.rows.values.contains(where: { $0.line > 0 }) else { continue }
            seen.insert(slice.uuid)
            builds.append((dsym, slice, dwarf))
            withLines += 1
        }
        if withLines > 0 { continue }
        if dsym.isRequired {
            throw Stop("\(dsym.dsymName) gives no line numbers for a 64-bit build, so nothing was uploaded. Set the build setting Debug Information Format to DWARF with dSYM File and Generate Debug Symbols to Yes.")
        }
        print("warning: upload-symbols: \(dsym.dsymName) has no line numbers for a 64-bit build, so it was not uploaded.")
    }

    var root: String?
    if let given = arguments.projectFolder {
        root = lexicallyNormal(given)
    } else {
        let stepFolder = arguments.archive == nil ? environment["SRCROOT"] : nil
        root = (stepFolder ?? projectFolderOfTheEntryPoint(builds)).flatMap { folderThatPathsStartFrom(project: $0) }
    }

    let tree = scratch.appendingPathComponent("maps")
    try? files.removeItem(at: tree)
    var pieces = 0
    var bytes = 0
    var hasAPathInTheProject = false
    for (dsym, build, dwarf) in builds {
        let found = try changes(in: build, dwarf, root: root, scratch: scratch)
        let maps = try mapPieces(found)
        try checkAgainstAtos(maps, found, dsym.dwarf, build, root: root, scratch: scratch)
        if dsym.isRequired {
            hasAPathInTheProject = hasAPathInTheProject || found.contains { $0.levels.contains { isInTheProject($0.source) } }
        }
        let folder = tree.appendingPathComponent(arguments.prefix).appendingPathComponent(build.uuid)
        try files.createDirectory(at: folder, withIntermediateDirectories: true)
        for (number, map) in maps.enumerated() {
            try map.write(to: folder.appendingPathComponent("\(number).map"))
            pieces += 1
            bytes += map.count
        }
    }
    if builds.contains(where: { $0.0.isRequired }) && !hasAPathInTheProject {
        print("warning: upload-symbols: no source file of the app is inside its project folder, so a crash will not name the place in the app's code. Name the folder with --project-folder=<folder>.")
    }
    if arguments.archive == nil { warnAboutDsymsNotDeclared(environment, dsymFiles) }
    guard pieces > 0 else { throw Stop("no dSYM had line numbers, so nothing was uploaded.") }

    let top = tree.appendingPathComponent(String(arguments.prefix.split(separator: "/")[0]))
    try upload(top, to: bucket, with: gcloud, key: key, scratch: scratch)
    let megabytes = String(format: "%.1f", Double(bytes) / 1_000_000)
    print("note: upload-symbols: uploaded the maps of \(counted(builds.count, "build")): \(counted(pieces, "piece")), \(megabytes) MB, to gs://\(bucket)/\(arguments.prefix)/")
}

setvbuf(stdout, nil, _IOLBF, 0)
do {
    try uploadSymbols()
} catch let stop as Stop {
    print("error: upload-symbols: \(stop.message)")
    exit(1)
} catch {
    print("error: upload-symbols: \(withoutHomeFolders(error.localizedDescription))")
    exit(1)
}
