import Foundation

private let addressesSpreadOverTheCode = 48
private let addressesWithInlining = 24
private let namesThatMayDiffer = 0.1

private struct Segment {
    var column: Int
    var source: Int
    var line: Int
    var name: Int
}

private struct DecodedPiece {
    var sources: [String]
    var names: [String]
    var lines: [[Segment]]

    init(_ data: Data) throws {
        guard let map = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let sources = map["sources"] as? [String], let names = map["names"] as? [String],
              let mappings = map["mappings"] as? String else { throw Stop("a map that was just written cannot be read") }
        self.sources = sources
        self.names = names
        let digits = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".utf8)
        var value = [UInt8: Int]()
        for (number, digit) in digits.enumerated() { value[digit] = number }
        var source = 0, line = 0, column = 0, name = 0
        lines = mappings.utf8.split(separator: UInt8(ascii: ";"), omittingEmptySubsequences: false).map { text in
            var at = 0
            return text.split(separator: UInt8(ascii: ",")).map { written in
                var fields: [Int] = []
                var number = 0, shift = 0
                for byte in written {
                    let digit = value[byte] ?? 0
                    number |= (digit & 31) << shift
                    shift += 5
                    if digit & 32 == 0 {
                        fields.append(number & 1 == 1 ? -(number >> 1) : number >> 1)
                        number = 0
                        shift = 0
                    }
                }
                at += fields[0]
                source += fields[1]
                line += fields[2]
                column += fields[3]
                name += fields[4]
                return Segment(column: at, source: source, line: line + 1, name: name)
            }
        }
    }

    func levels(at offset: Int) -> [Level] {
        var found: [Level] = []
        for segments in lines {
            guard let segment = segments.last(where: { $0.column <= offset }) else { break }
            let level = Level(name: names[segment.name], source: sources[segment.source], line: segment.line)
            if level.source == compilerGeneratedSource && level.name.isEmpty { break }
            found.append(level)
        }
        return found
    }
}

private func spread<T>(_ all: [T], _ count: Int) -> [T] {
    all.count <= count ? all : (0..<count).map { all[$0 * all.count / count] }
}

private let atosLine = #/^(.*?) \(in .*?\) (?:\((.*):([0-9]+)\)|\+ [0-9]+)$/#

private func atosAnswers(_ offsets: [Int], _ file: URL, _ build: Build, root: String?, scratch: URL) throws -> [[Level]] {
    let list = scratch.appendingPathComponent("\(build.uuid).offsets")
    try offsets.map { "0x" + String($0, radix: 16) }.joined(separator: "\n").write(to: list, atomically: false, encoding: .utf8)
    let output = try xcodeTool(
        ["atos", "-o", file.path, "-arch", build.architecture, "-offset", "-i", "-fullPath", "-f", list.path], scratch: scratch
    )
    var answers: [[Level]] = []
    var levels: [Level] = []
    for text in output.split(separator: "\n", omittingEmptySubsequences: false) {
        if answers.count == offsets.count { break }
        if text.isEmpty {
            answers.append(levels)
            levels = []
        } else if let match = text.wholeMatch(of: atosLine) {
            var level = Level.nothing
            level.name = shortened(withoutHomeFolders(String(match.1)))
            if let path = match.2, let line = match.3.flatMap({ Int($0) }), line > 0 {
                level.source = shownSource(String(path), from: root)
                if level.source != compilerGeneratedSource { level.line = line }
            }
            levels.append(level)
        } else {
            levels.append(Level(name: shortened(String(text)), source: compilerGeneratedSource, line: 1))
        }
    }
    return answers
}

/// Looks up some dozens of addresses in the maps, as a receiver does, and with Apple's `atos`, and
/// stops when they differ: a new Xcode can change what `dwarfdump` prints.
func checkAgainstAtos(
    _ maps: [Data], _ changes: [Change], _ file: URL, _ build: Build, root: String?, scratch: URL
) throws {
    let known = changes.indices.dropLast().filter { index in
        changes[index].levels.contains { $0.source != compilerGeneratedSource }
    }
    let inlined = known.filter { changes[$0].levels.count > 1 }
    let sample = Set(spread(known, addressesSpreadOverTheCode) + spread(inlined, addressesWithInlining))
    let offsets = sample.sorted().map { changes[$0].offset }
    let atos = try atosAnswers(offsets, file, build, root: root, scratch: scratch)
    let name = file.lastPathComponent
    guard atos.count == offsets.count else {
        throw Stop("The check of \(name) with atos gave \(atos.count) answers for \(offsets.count) addresses, so its maps were not uploaded. Please report this with the version of Xcode.")
    }
    var pieces: [Int: DecodedPiece] = [:]
    var namesCompared = 0
    var namesDiffering = 0
    for (offset, expected) in zip(offsets, atos) {
        let number = offset / bytesOfCodeInAPiece
        if pieces[number] == nil { pieces[number] = try DecodedPiece(maps[number]) }
        let found = pieces[number]!.levels(at: offset)
        let samePlaces = found.count == expected.count
            && zip(found, expected).allSatisfy { $0.source == $1.source && $0.line == $1.line }
        guard samePlaces else {
            func shown(_ levels: [Level]) -> String {
                levels.map { "\($0.name) (\($0.source):\($0.line))" }.joined(separator: " < ")
            }
            throw Stop("The map of \(name) differs from atos at offset 0x\(String(offset, radix: 16)): the map says \(shown(found)), atos says \(shown(expected)). Nothing was uploaded. Please report this with the version of Xcode.")
        }
        namesCompared += found.count
        namesDiffering += zip(found, expected).filter { $0.name != $1.name }.count
    }
    if Double(namesDiffering) > Double(namesCompared) * namesThatMayDiffer {
        throw Stop("\(namesDiffering) of \(namesCompared) function names in the map of \(name) differ from those of atos. Nothing was uploaded. Please report this with the version of Xcode.")
    }
}
