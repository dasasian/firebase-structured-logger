import Foundation

private let homeFoldersAreIn = "/Users/"
private let codeOfSeveralFunctions = "<deduplicated_symbol>"

func lexicallyNormal(_ path: String) -> String {
    var parts: [Substring] = []
    for part in path.split(separator: "/") where part != "." {
        if part == "..", let last = parts.last, last != ".." {
            parts.removeLast()
        } else {
            parts.append(part)
        }
    }
    return (path.hasPrefix("/") ? "/" : "") + parts.joined(separator: "/")
}

private func isAHomeFolderOrAboveOne(_ folder: String) -> Bool {
    let home = lexicallyNormal(homeFolder)
    if folder == home || home.hasPrefix(folder + "/") || folder == "/" { return true }
    return folder + "/" == homeFoldersAreIn
        || (folder.hasPrefix(homeFoldersAreIn) && !folder.dropFirst(homeFoldersAreIn.count).contains("/"))
}

/// The folder that paths are written from: the top of the git repository that holds `project`, else
/// `project` itself, so that a package beside the project is still the app's own code.
/// `nil` for a folder that would put the folders of a person's home into the paths.
func folderThatPathsStartFrom(project: String) -> String? {
    var folder = lexicallyNormal(project)
    if isAHomeFolderOrAboveOne(folder) { return nil }
    var above = folder
    while above.contains("/"), !isAHomeFolderOrAboveOne(above) {
        if FileManager.default.fileExists(atPath: above + "/.git") {
            folder = above
            break
        }
        above = (above as NSString).deletingLastPathComponent
    }
    return folder
}

/// A source path as a map holds it: from `root` for a file inside it, the file's name only for one outside.
func shownSource(_ path: String, from root: String?) -> String {
    if path.hasSuffix(compilerGeneratedSource) { return compilerGeneratedSource }
    let normal = lexicallyNormal(path)
    var inside: Substring?
    if !normal.hasPrefix("/") {
        if !normal.hasPrefix("../") { inside = normal[...] }
    } else if let root, normal.hasPrefix(root + "/") {
        inside = normal.dropFirst(root.count + 1)
    }
    guard let inside else { return (normal as NSString).lastPathComponent }
    return inside.contains("/") ? String(inside) : "./" + inside
}

/// The names as Swift and C++ code shows them.
func readableNames(of stored: [String], scratch: URL) throws -> [String: String] {
    var readable: [String: String] = [:]
    let cxx = stored.filter { $0.hasPrefix("_Z") || $0.hasPrefix("__Z") }
    let others = stored.filter { !($0.hasPrefix("_Z") || $0.hasPrefix("__Z")) }
    for (names, tool) in [(others, ["swift-demangle", "-simplified", "-compact"]), (cxx, ["c++filt"])] where !names.isEmpty {
        let shown = try xcodeTool(tool, input: names.joined(separator: "\n") + "\n", scratch: scratch)
            .split(separator: "\n", omittingEmptySubsequences: false)
        guard shown.count >= names.count else { throw Stop("\(tool[0]) gave fewer names than it was asked for") }
        for (name, shownName) in zip(names, shown) { readable[name] = withoutHomeFolders(String(shownName)) }
    }
    return readable
}

/// Every change in what the code is, in the order of the offsets from the start of the binary.
func changes(in build: Build, _ dwarf: Dwarf, root: String?, scratch: URL) throws -> [Change] {
    var stored = Set(dwarf.functions.map(\.name))
    stored.formUnion(build.symbols.map(\.name))
    stored.remove("")
    stored.remove(codeOfSeveralFunctions)
    let readable = try readableNames(of: stored.sorted(), scratch: scratch)

    var sources: [String: String] = [:]
    func level(_ name: String, at position: SourcePosition?) -> Level {
        var level = Level.nothing
        level.name = name == codeOfSeveralFunctions ? name : readable[name] ?? ""
        if let position, position.line > 0 {
            if sources[position.file] == nil { sources[position.file] = shownSource(position.file, from: root) }
            level.source = sources[position.file]!
            if level.source != compilerGeneratedSource { level.line = position.line }
        }
        return level
    }

    var starting: [UInt64: [Int]] = [:]
    var stopping: [UInt64: Set<Int>] = [:]
    for (index, function) in dwarf.functions.enumerated() {
        starting[function.code.lowerBound, default: []].append(index)
        stopping[function.code.upperBound, default: []].insert(index)
    }
    var symbolAt: [UInt64: String] = [:]
    for symbol in build.symbols {
        let isAlsoAnother = symbolAt[symbol.address].map { $0 != symbol.name } ?? false
        symbolAt[symbol.address] = isAlsoAnother ? codeOfSeveralFunctions : symbol.name
    }

    var addresses = Set(starting.keys)
    addresses.formUnion(stopping.keys)
    addresses.formUnion(dwarf.rows.keys)
    addresses.formUnion(dwarf.ends)
    addresses.formUnion(symbolAt.keys)
    addresses.insert(build.code.upperBound)

    var active: [Int] = []
    var position: SourcePosition?
    var symbol = ""
    var found: [Change] = []
    for address in addresses.sorted() where address >= build.code.lowerBound && address <= build.code.upperBound {
        if let stopped = stopping[address] { active.removeAll { stopped.contains($0) } }
        if let started = starting[address] {
            active += started
            active.sort { dwarf.functions[$0].depth > dwarf.functions[$1].depth }
        }
        if dwarf.ends.contains(address) { position = nil }
        if let row = dwarf.rows[address] { position = row }
        if let name = symbolAt[address] { symbol = name }

        var levels: [Level] = []
        if address < build.code.upperBound {
            var here = position
            for index in symbol == codeOfSeveralFunctions ? [] : active {
                let function = dwarf.functions[index]
                let isOutermost = function.calledFrom == nil
                levels.append(level(function.name.isEmpty && isOutermost ? symbol : function.name, at: here))
                if isOutermost { break }
                here = function.calledFrom
            }
            if levels.isEmpty, position != nil || !symbol.isEmpty {
                levels = [level(symbol, at: symbol == codeOfSeveralFunctions ? nil : position)]
            }
        }
        let offset = Int(address - build.loadAddress)
        if found.last?.levels != levels { found.append(Change(offset: offset, levels: levels)) }
    }
    return found
}
