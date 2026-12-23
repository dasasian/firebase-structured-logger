import Foundation

struct Symbol {
    var address: UInt64
    var name: String
}

/// What the header of one processor's part of a dSYM says. `symbols` are those of its code, in the order of their addresses.
struct Build {
    var uuid: String
    var architecture: String
    var loadAddress: UInt64
    var code: Range<UInt64>
    var symbols: [Symbol]
}

private let magic64: UInt32 = 0xfeed_facf
private let fatMagic: UInt32 = 0xcafe_babe
private let fatMagic64: UInt32 = 0xcafe_babf
private let loadSegment64: UInt32 = 0x19
private let loadSymbolTable: UInt32 = 0x2
private let loadUUID: UInt32 = 0x1b
private let processorARM64: UInt32 = 0x0100_000c
private let processorX86: UInt32 = 0x0100_0007
private let arm64e: UInt32 = 2
private let symbolTypeMask: UInt8 = 0x0e
private let symbolInASection: UInt8 = 0x0e
private let debuggerSymbolMask: UInt8 = 0xe0

private struct Bytes {
    let data: Data

    func number<T: FixedWidthInteger>(_ type: T.Type, at offset: Int) throws -> T {
        guard offset >= 0, offset + MemoryLayout<T>.size <= data.count else { throw Stop("it ends too early") }
        return data.withUnsafeBytes { T(littleEndian: $0.loadUnaligned(fromByteOffset: offset, as: T.self)) }
    }

    func text(at offset: Int, atMost: Int) -> String {
        guard offset >= 0, offset < data.count else { return "" }
        let slice = data[offset..<min(data.count, offset + atMost)]
        return String(decoding: slice.prefix { $0 != 0 }, as: UTF8.self)
    }
}

private func build(in bytes: Bytes, at start: Int) throws -> Build? {
    guard try bytes.number(UInt32.self, at: start) == magic64 else { return nil }
    let processor = try bytes.number(UInt32.self, at: start + 4)
    let subtype = try bytes.number(UInt32.self, at: start + 8) & 0x00ff_ffff
    let architecture: String
    switch processor {
    case processorARM64: architecture = subtype == arm64e ? "arm64e" : "arm64"
    case processorX86: architecture = "x86_64"
    default: return nil
    }
    var uuid = ""
    var loadAddress: UInt64 = 0
    var code: Range<UInt64> = 0..<0
    var codeSection = 0
    var sectionsBefore = 0
    var symbolTable: (offset: Int, count: Int, strings: Int)?
    var command = start + 32
    for _ in 0..<(try bytes.number(UInt32.self, at: start + 16)) {
        let kind = try bytes.number(UInt32.self, at: command)
        let size = Int(try bytes.number(UInt32.self, at: command + 4))
        if kind == loadUUID {
            let raw = (0..<16).map { bytes.data[command + 8 + $0] }
            uuid = raw.withUnsafeBytes { NSUUID(uuidBytes: $0.bindMemory(to: UInt8.self).baseAddress).uuidString }
        } else if kind == loadSegment64 {
            let segment = bytes.text(at: command + 8, atMost: 16)
            let sections = Int(try bytes.number(UInt32.self, at: command + 64))
            if segment == "__TEXT" { loadAddress = try bytes.number(UInt64.self, at: command + 24) }
            for index in 0..<sections {
                let section = command + 72 + index * 80
                if segment == "__TEXT", bytes.text(at: section, atMost: 16) == "__text" {
                    let address = try bytes.number(UInt64.self, at: section + 32)
                    code = address..<(address + (try bytes.number(UInt64.self, at: section + 40)))
                    codeSection = sectionsBefore + index + 1
                }
            }
            sectionsBefore += sections
        } else if kind == loadSymbolTable {
            symbolTable = (
                start + Int(try bytes.number(UInt32.self, at: command + 8)),
                Int(try bytes.number(UInt32.self, at: command + 12)),
                start + Int(try bytes.number(UInt32.self, at: command + 16))
            )
        }
        command += size
    }
    var symbols: [Symbol] = []
    if let symbolTable {
        for index in 0..<symbolTable.count {
            let entry = symbolTable.offset + index * 16
            let type = try bytes.number(UInt8.self, at: entry + 4)
            let section = Int(try bytes.number(UInt8.self, at: entry + 5))
            let address = try bytes.number(UInt64.self, at: entry + 8)
            guard type & debuggerSymbolMask == 0, type & symbolTypeMask == symbolInASection, section == codeSection,
                  code.contains(address) else { continue }
            var name = bytes.text(at: symbolTable.strings + Int(try bytes.number(UInt32.self, at: entry)), atMost: 4096)
            if name.hasPrefix("_") { name.removeFirst() }
            if !name.isEmpty, !name.hasPrefix("ltmp") { symbols.append(Symbol(address: address, name: name)) }
        }
    }
    symbols.sort { ($0.address, $0.name) < ($1.address, $1.name) }
    guard !uuid.isEmpty, !code.isEmpty else { return nil }
    return Build(uuid: uuid, architecture: architecture, loadAddress: loadAddress, code: code, symbols: symbols)
}

/// The parts of a dSYM's DWARF file that hold code, one for each processor type.
func builds(inDwarfFile file: URL) throws -> [Build] {
    let bytes = Bytes(data: try Data(contentsOf: file, options: .mappedIfSafe))
    let magic = UInt32(bigEndian: try bytes.number(UInt32.self, at: 0))
    guard magic == fatMagic || magic == fatMagic64 else { return try [build(in: bytes, at: 0)].compactMap { $0 } }
    let count = UInt32(bigEndian: try bytes.number(UInt32.self, at: 4))
    return try (0..<Int(count)).compactMap { index in
        let start = magic == fatMagic
            ? Int(UInt32(bigEndian: try bytes.number(UInt32.self, at: 8 + index * 20 + 8)))
            : Int(UInt64(bigEndian: try bytes.number(UInt64.self, at: 8 + index * 32 + 8)))
        return try build(in: bytes, at: start)
    }
}
