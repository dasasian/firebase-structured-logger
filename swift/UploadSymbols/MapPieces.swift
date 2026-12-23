import Foundation

let compilerGeneratedSource = "<compiler-generated>"
let bytesOfCodeInAPiece = 262_144
private let layoutVersionTheReceiversRead = 1
private let charactersANameMayHave = 300
private let cutMark: Character = "…"
private let base64Digits = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".utf8)

/// One function at an address. An address holds the innermost first, then those it was inlined into.
struct Level: Hashable, Codable {
    var name: String
    var source: String
    var line: Int

    static let nothing = Level(name: "", source: compilerGeneratedSource, line: 1)
}

/// What the code is from `offset` up to the next change. No levels: nothing is known there.
struct Change: Codable {
    var offset: Int
    var levels: [Level]
}

/// `name` with each outermost pair of generic brackets emptied, `nil` where they do not pair up, as
/// around an operator.
private func withoutGenericArguments(_ name: String) -> String? {
    var kept = ""
    var depth = 0
    var before: Character = " "
    var rest = name[...]
    while let character = rest.popFirst() {
        if character == "<", let next = rest.first, next != " ", next != "=" {
            if depth == 0 { kept += "<\(cutMark)" }
            depth += 1
        } else if character == ">", before != "-" {
            if depth == 0 { return nil }
            depth -= 1
            if depth == 0 { kept.append(character) }
        } else if depth == 0 {
            kept.append(character)
        }
        before = character
    }
    return depth == 0 ? kept : nil
}

/// A name as a map holds it. A receiver reads a whole piece for one address, and the name of a
/// symbol made for a nested generic type can have 100,000 characters, so a long name loses its
/// generic arguments, which no reader of a function's name looks at. One that is still too long is
/// cut and ends with `…`, which tells a receiver that no function's name is in it.
func shortened(_ name: String) -> String {
    if name.count <= charactersANameMayHave { return name }
    let plain = withoutGenericArguments(name) ?? name
    if plain.count <= charactersANameMayHave { return plain }
    return String(plain.prefix(charactersANameMayHave - 1)) + String(cutMark)
}

private struct Numbered {
    var numbers: [String: Int] = [:]
    var all: [String] = []

    mutating func number(of text: String) -> Int {
        if let known = numbers[text] { return known }
        numbers[text] = all.count
        all.append(text)
        return all.count - 1
    }
}

private func appendVLQ(_ value: Int, to bytes: inout [UInt8]) {
    var rest = value < 0 ? (-value << 1) | 1 : value << 1
    repeat {
        var digit = rest & 31
        rest >>= 5
        if rest > 0 { digit |= 32 }
        bytes.append(base64Digits[digit])
    } while rest > 0
}

private struct Segment {
    var offset: Int
    var level: Level?
}

private func linesOfInlining(_ changes: [Change]) -> [[Segment]] {
    var lines: [[Segment]] = []
    for change in changes {
        while lines.count < change.levels.count { lines.append([]) }
        for depth in lines.indices {
            let level = depth < change.levels.count ? change.levels[depth] : nil
            if let last = lines[depth].last {
                if last.level != level { lines[depth].append(Segment(offset: change.offset, level: level)) }
            } else if level != nil {
                lines[depth].append(Segment(offset: change.offset, level: level))
            }
        }
    }
    return lines
}

/// The source maps of one build, piece `n` for the offsets from `n * bytesOfCodeInAPiece`.
/// `changes` are in the order of their offsets.
func mapPieces(_ changes: [Change]) throws -> [Data] {
    let lines = linesOfInlining(changes)
    var reached = [Int](repeating: 0, count: lines.count)
    let lastOffset = changes.last?.offset ?? 0
    var pieces: [Data] = []
    for number in 0...(lastOffset / bytesOfCodeInAPiece) {
        let start = number * bytesOfCodeInAPiece
        let end = start + bytesOfCodeInAPiece
        var sources = Numbered()
        var names = Numbered()
        var mappings: [UInt8] = []
        var source = 0, line = 0, name = 0
        for (depth, segments) in lines.enumerated() {
            if depth > 0 { mappings.append(UInt8(ascii: ";")) }
            var column = 0
            var isFirst = true
            while reached[depth] + 1 < segments.count, segments[reached[depth] + 1].offset <= start { reached[depth] += 1 }
            var index = reached[depth]
            while index < segments.count, segments[index].offset < end {
                let segment = segments[index]
                let level = segment.level ?? .nothing
                let at = max(segment.offset, start)
                if !isFirst { mappings.append(UInt8(ascii: ",")) }
                isFirst = false
                let sourceNumber = sources.number(of: level.source)
                let nameNumber = names.number(of: shortened(level.name))
                appendVLQ(at - column, to: &mappings)
                appendVLQ(sourceNumber - source, to: &mappings)
                appendVLQ(level.line - 1 - line, to: &mappings)
                appendVLQ(0, to: &mappings)
                appendVLQ(nameNumber - name, to: &mappings)
                column = at
                source = sourceNumber
                line = level.line - 1
                name = nameNumber
                index += 1
            }
        }
        let map: [String: Any] = [
            "version": 3, "x_fsl": layoutVersionTheReceiversRead, "sources": sources.all, "names": names.all,
            "mappings": String(decoding: mappings, as: UTF8.self),
        ]
        pieces.append(try JSONSerialization.data(withJSONObject: map, options: [.sortedKeys, .withoutEscapingSlashes]))
    }
    return pieces
}
