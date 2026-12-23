import Foundation

struct SourcePosition: Equatable {
    var file: String
    var line: Int
}

/// A function's code as DWARF says it: one of its own, or a copy inlined into another at `calledFrom`.
struct Function {
    var code: Range<UInt64>
    var depth: Int
    var name: String
    var calledFrom: SourcePosition?
}

struct Dwarf {
    var functions: [Function] = []
    var rows: [UInt64: SourcePosition] = [:]
    var ends: Set<UInt64> = []
    var folderOfTheEntryPoint: String?
}

private func starts(_ line: UnsafePointer<CChar>, _ prefix: StaticString) -> Bool {
    strncmp(line, UnsafeRawPointer(prefix.utf8Start).assumingMemoryBound(to: CChar.self), prefix.utf8CodeUnitCount) == 0
}

private func quoted(_ line: UnsafePointer<CChar>) -> String? {
    guard let first = strchr(line, 34), let last = strrchr(line, 34), last > first else { return nil }
    return String(decoding: UnsafeRawBufferPointer(start: first + 1, count: last - first - 1), as: UTF8.self)
}

private func numberInBrackets(_ line: UnsafePointer<CChar>) -> Int {
    guard let bracket = strchr(line, 40) else { return 0 }
    return strtol(bracket + 1, nil, 0)
}

private func hexadecimals(_ line: UnsafePointer<CChar>) -> [UInt64] {
    var found: [UInt64] = []
    var next = UnsafePointer(strstr(line, "0x"))
    while let here = next {
        var end: UnsafeMutablePointer<CChar>?
        found.append(strtoull(here, &end, 16))
        next = UnsafePointer(strstr(end!, "0x"))
    }
    return found
}

private func joined(_ folder: String, _ name: String) -> String {
    name.hasPrefix("/") || folder.isEmpty ? name : folder + "/" + name
}

private struct DIE {
    var depth = 0
    var linkageName: String?
    var referencedName: String?
    var plainName: String?
    var ranges: [Range<UInt64>] = []
    var callFile: String?
    var callLine = 0
    var isInlined = false

    var name: String { linkageName ?? referencedName ?? plainName ?? "" }
}

private func readInfo(_ file: URL, _ build: Build, into dwarf: inout Dwarf) throws -> [UInt64: String] {
    var folderOfTable: [UInt64: String] = [:]
    var folder = ""
    var table: UInt64?
    var inUnit = false
    var die: DIE?
    var lowest: UInt64 = 0
    let entryPoint = build.symbols.first { $0.name == "main" }?.address

    func closeDIE() {
        guard let die else { return }
        for range in die.ranges where build.code.contains(range.lowerBound) {
            let calledFrom = die.isInlined ? SourcePosition(file: die.callFile ?? compilerGeneratedSource, line: die.callLine) : nil
            dwarf.functions.append(Function(code: range, depth: die.depth, name: die.name, calledFrom: calledFrom))
            if range.lowerBound == entryPoint, !die.isInlined { dwarf.folderOfTheEntryPoint = folder }
        }
    }

    func closeUnit() {
        if inUnit, let table { folderOfTable[table] = folder }
        inUnit = false
    }

    try eachLine(ofXcodeTool: ["dwarfdump", "--arch=\(build.architecture)", "--debug-info", file.path]) { line in
        if line[0] == UInt8(ascii: "0"), line[1] == UInt8(ascii: "x"), let colon = strchr(line, 58) {
            closeDIE()
            die = nil
            var tag = UnsafePointer(colon) + 1
            var depth = 0
            while tag.pointee == 32 {
                tag += 1
                depth += 1
            }
            if starts(tag, "DW_TAG_compile_unit") {
                closeUnit()
                folder = ""
                table = nil
                inUnit = true
            } else if starts(tag, "DW_TAG_subprogram") {
                die = DIE(depth: depth)
            } else if starts(tag, "DW_TAG_inlined_subroutine") {
                die = DIE(depth: depth, isInlined: true)
            }
            return
        }
        var attribute = UnsafePointer(line)
        while attribute.pointee == 32 || attribute.pointee == 9 { attribute += 1 }
        guard die != nil else {
            if starts(attribute, "DW_AT_comp_dir") {
                folder = quoted(attribute) ?? folder
            } else if starts(attribute, "DW_AT_stmt_list") {
                table = hexadecimals(attribute).first
            }
            return
        }
        if starts(attribute, "DW_AT_low_pc") {
            lowest = hexadecimals(attribute).first ?? 0
        } else if starts(attribute, "DW_AT_high_pc") {
            if let highest = hexadecimals(attribute).first, highest > lowest { die!.ranges.append(lowest..<highest) }
        } else if starts(attribute, "[0x") {
            let ends = hexadecimals(attribute)
            if ends.count > 1, ends[1] > ends[0] { die!.ranges.append(ends[0]..<ends[1]) }
        } else if starts(attribute, "DW_AT_call_file") {
            die!.callFile = quoted(attribute)
        } else if starts(attribute, "DW_AT_call_line") {
            die!.callLine = numberInBrackets(attribute)
        } else if starts(attribute, "DW_AT_linkage_name") {
            die!.linkageName = quoted(attribute)
        } else if starts(attribute, "DW_AT_abstract_origin") || starts(attribute, "DW_AT_specification") {
            die!.referencedName = quoted(attribute)
        } else if starts(attribute, "DW_AT_name") {
            die!.plainName = quoted(attribute)
        }
    }
    closeDIE()
    closeUnit()
    return folderOfTable
}

private func readLines(_ file: URL, _ build: Build, folderOfTable: [UInt64: String], into dwarf: inout Dwarf) throws {
    var compilationFolder = ""
    var folders: [Int: String] = [:]
    var files: [Int: String] = [:]
    var pendingFile = 0
    var pendingName = ""
    try eachLine(ofXcodeTool: ["dwarfdump", "--arch=\(build.architecture)", "--debug-line", file.path]) { line in
        if line[0] == UInt8(ascii: "0"), line[1] == UInt8(ascii: "x") {
            var end: UnsafeMutablePointer<CChar>?
            let address = strtoull(line, &end, 16)
            guard build.code.contains(address) || build.code.upperBound == address else { return }
            let lineNumber = strtol(end!, &end, 10)
            _ = strtol(end!, &end, 10)
            let fileNumber = strtol(end!, &end, 10)
            if strstr(end!, "end_sequence") != nil {
                dwarf.ends.insert(address)
            } else {
                dwarf.rows[address] = SourcePosition(file: files[fileNumber] ?? compilerGeneratedSource, line: lineNumber)
            }
        } else if starts(line, "debug_line[") {
            compilationFolder = hexadecimals(line).first.flatMap { folderOfTable[$0] } ?? ""
            folders = [:]
            files = [:]
        } else if starts(line, "include_directories[") {
            folders[strtol(line + 20, nil, 10)] = quoted(line)
        } else if starts(line, "file_names[") {
            pendingFile = strtol(line + 11, nil, 10)
        } else if starts(line, "           name: ") {
            pendingName = quoted(line) ?? ""
        } else if starts(line, "      dir_index: ") {
            let folder = folders[strtol(line + 17, nil, 10)] ?? ""
            files[pendingFile] = joined(compilationFolder, joined(folder, pendingName))
        }
    }
}

/// Reads what `dwarfdump` prints of one build.
func readDwarf(_ file: URL, _ build: Build) throws -> Dwarf {
    var dwarf = Dwarf()
    let folderOfTable = try readInfo(file, build, into: &dwarf)
    try readLines(file, build, folderOfTable: folderOfTable, into: &dwarf)
    return dwarf
}
